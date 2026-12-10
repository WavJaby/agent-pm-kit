# STATE req295 F-a0 (thin entries) -- WIP, branch t3/thin-module-entries

Tree is NOT runnable at this commit. Finish before any test run.

## Done (this commit)
- git mv (history kept): hooks/{config-links,dispatch-log,lang-check,pace}.mjs -> lib/; lib/account.mjs -> lib/account-core.mjs; lib/detach.mjs -> lib/detach-core.mjs; lib/keepalive.mjs -> lib/keepalive-core.mjs; lib/statusline.mjs -> lib/statusline-core.mjs.
- Library bodies with `export function main()` (or `export async function main()`) and isDirectRun / argv guard removed: lib/pace.mjs, lib/config-links.mjs, lib/dispatch-log.mjs (old `main(mode)` renamed `runMode`), lib/lang-check.mjs, lib/account-core.mjs.
- Thin entries written: hooks/{pace,config-links,dispatch-log,lang-check}.mjs, lib/account.mjs.

## Next (in order)
1. lib/detach-core.mjs: delete isMain + realpathSync import; `export function main()` = launch(argv[2], argv.slice(3)); startDetached spawns `fileURLToPath(new URL("./detach.mjs", import.meta.url))` (names the entry). New lib/detach.mjs entry.
2. lib/keepalive-core.mjs: old `main(args)` -> `command(args)`; `export function main()` with the try/catch body; delete isMain. New lib/keepalive.mjs entry. tests/test_parity.py ~L443: keepalive URL -> keepalive-core.mjs (it imports POLL_S).
3. lib/statusline-core.mjs: `export` on `function main()` (L275), delete guard (L296). New lib/statusline.mjs entry. tests/test_statusline.mjs L13 -> statusline-core.mjs.
4. Import fixes: lib/config.mjs + lib/memory.mjs (`./account.mjs` -> `./account-core.mjs`); hooks/session-acct.mjs (`../lib/account.mjs` -> `../lib/account-core.mjs`); lib/personal.mjs + hooks/bootstrap.mjs (detach -> detach-core); hooks/project-state.mjs (`./dispatch-log.mjs` -> `../lib/dispatch-log.mjs`, `./pace.mjs` -> `../lib/pace.mjs`). Trap: until this is done, project-state imports the ENTRY hooks/dispatch-log.mjs, which runs main() on import.
5. Run-only modules, guard removed, no split: hooks/project-state.mjs (~L216), hooks/session-note.mjs (two guards, L147/L154), skills/project-docs/hooks/notes-context.mjs (L142), skills/project-docs/hooks/notes-stop.mjs (L810). sticky.mjs: delete isDirectRun (L265-272) and imports only it used.
6. Test + tool imports: tests/test_account.mjs L8 (tierOf -> account-core); test_config.mjs L8 (pace); test_config_links.mjs L8; test_dispatch_log.mjs L11 + template imports L174/190/204 (pathToFileURL(hook("dispatch-log.mjs"))) -> lib; test_language.mjs L7; test_pace.mjs L7, L225, L246-251 (TDZ test: delete, obsolete), L269, L287, L349; test_quota_status.py L253 (`./hooks/pace.mjs` -> `./lib/pace.mjs`); test_parity.py L265, L277, L289 (dispatch-log URL -> lib); skills/project-docs/tools/selftest.py L2229 (dispatch-log writer path -> lib).
7. New tests/test_entries.mjs: (a) no .mjs under hooks/ lib/ skills/ matches argv[1] / isDirectRun / isMain; (b) no .mjs or .py under the plugin imports an entry (static `from "..."`, `import("...")`, template `from ${...new URL("...")}`, Python `from './x.mjs'`). Entry set = hooks.json args + lib/launch.mjs TABLE + lib/account.mjs + lib/detach.mjs. Break once on purpose (add an isDirectRun line to a lib file, and an import of an entry to a test): both must fail; revert.
8. Done check: `grep -rn "isDirectRun\|isMain" plugins` = 0; merge main; `uv run tools/ci_local.py` > .tmp/req295-fa0/ci.log, verdict lines printed (rerun alone on load timeout, report both).

## Traps
- lib modules import ../hooks/sticky.mjs and ../hooks/cjk.mjs (sticky stays in hooks/: another worker edits it). Accepted; report it.
- Entries call main() at import time: any remaining import of an entry runs a hook body. Grep for it before testing.
- hooks/dispatch-log.mjs and hooks/pace.mjs are now entries; hooks/project-state.mjs must import lib paths (step 4).
- Shebang: only the entry keeps `#!/usr/bin/env node` (hooks/config-links.mjs).
- Edit-tool only for single-file content; the cross-file import rewrites in step 4/6 are one-pattern replaces (Bash sed, dry run first).
