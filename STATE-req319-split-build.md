# STATE req319-split-build (stopped at the context cap)

Brief: D4 steps 2+3 of `docs/.agent/plan/plugin/req319-rule-split.md` (main checkout E:/MyProjects/agent-pm-kit). Draft: `docs/.agent/plan/plugin/evidence/req319-split/` + git.md line 4 ("Create worktrees one at a time") to shared.

## Design (decided, partly built)

- Shipped: core rules in `rules/{shared,pm,worker}/*.md` (draft texts, built by the draft's build.py with the Q13 flip; `check.py` OK); modules stay `rules/modules/*.md`, installed into the dir of their `binds` (all -> shared, pm -> pm, workers -> worker).
- Installed name = `"<audience>/<stem>"` (setup.json `installed`, `rules`, `keep`, platform `rules`); copy at `<state>/rules/<audience>/<stem>.md` (`installed_path`).
- Claude link `<config>/rules/agent-pm-kit` -> `<state>/rules/shared`; `link_status` also counts the pre-split target `<state>/rules` as ours, so apply relinks it.
- Codex override: shared stems only, sorted by name (zz-baseline last). Antigravity: `agent-pm-kit-<stem>.md` per shared stem; pm/worker/old files removed when ours.
- `pre_split(rec)` = a recorded name without "/": compare/apply refuse (names `SPLIT_MIGRATION` = `0.1.25_rules_split`), `sync_rules` and `personal.codex_sync` do nothing -> old install keeps working on old copies.

## Done (setup.py, personal.py, rules/)

- setup.py helpers: `AUDIENCES`, `BINDS_DIR`, `rule_files` -> [(name, path)], `module_name`, `installed_path`, `source_file`, `recorded_names`, `pre_split`, `shared_stems`, `link_rules(target=)`; compare/copy/sync/agy/codex rewritten; docstring updated.
- Selftest (`python tools/setup.py check --selftest`): main fixtures, rules link, platforms, modules pass.

## Next

1. Selftest still failing: `group_selftest` "group sync" expectations (installed names now `pm/<m>`), `rule_tree_problems` (uses `rule_files` as paths; headings repeat across audience files of one stem: exempt `#` lines shared by `<a>/<stem>` parts), `keep_selftest` / `sync_selftest` (flat paths, `RULES_DIR/git.md`), `rule_tree_selftest` mutations (`git.md` -> `shared/git.md`).
2. `lib/rules.mjs`: `rulesSha` + `setUnchanged` same as Python (names `<aud>/<stem>.md`, `module_name`); `staleCopies` -> [] for a pre-split record, paths `<aud>/<stem>`; replace `workerRules` with `roleRules(state, role)` (= `<state>/rules/<role>/*.md` sorted, joined) + note chunking (<= 9,000 chars incl. sticky header, 2 parts, overflow -> "read <paths>" line).
3. `lib/modules.mjs`: `rulesImported(state)` = setup.json choice import.
4. New hook `hooks/role-rules.mjs <part>` in hooks.json SessionStart (two entries, part 1 and 2): PM -> pm/, Worker -> worker/, silent on source `resume` (F6) and when Claude rules not imported.
5. `session-note.mjs`: `agentNote` -> worker/ from state, drop omitClaudeMd lines + projectLine; `workerNote` -> imported: worker/; not imported: shared/ + worker/. `agents/*.md`: drop `omitClaudeMd: true`.
6. Migration `migrations/0.1.25_rules_split.py` (global): pending = `pre_split(rec)` or a group link -> `<state>/rules`; plan/apply: back up setup.json + `<state>/rules/**` + platform files, move kept flat files (module -> its dir; personal-memory -> pm/; cut core -> `shared/<stem>.md`, plan warns lines may repeat) and added flat files -> `shared/`, delete installed flat copies, rewrite record names, then `S.apply(cfg, choice)` + `S.platform_apply(p, "import")` per imported platform; failure -> `S.restore(bdir)` + relink old targets. `0.1.19_rules_dir` must call `S.link_rules(dirs, target=S.installed_dir())`.
7. Tests: test_hooks (SubagentStart note, omitClaudeMd assertion at :190, rulesSha fixtures :288-422, workerRules at :321), test_parity (rulesSha/setUnchanged), test_migrate (RulesDir, RulesModules + new split class), test_modules, test_update.mjs:320 (`rules/worker.md` -> `rules/worker/worker.md`); 9,000-char test per note.
8. Docs: SKILL.md:8/:95 + references antigravity.md/t3.md (`rules/worker.md` -> `rules/worker/worker.md`, role table now `rules/shared/roles.md`), setup SKILL.md, INSTALL.md:20/38, CHANGELOG Unreleased (Action needed: migration 0.1.25_rules_split).
9. Merge local main, gate: `uv run --no-project --quiet tools/ci_local.py --task req319-split-build`.

## Traps

- Never derive selftest expectations from the code under test: use `spec_core`, `fresh_installed`, `tree_md`, `SPEC_DIRS` (selftest helpers).
- Sizes (draft build): shared 19,901, pm 7,373, worker 5,370 chars; PM 27,274, worker 25,271 (today 32,256 both; native agent 15,659).
- Open: `agent-pm-kit-personal` index link unchanged (brief); Claude load order of `zz-baseline.md` in `rules/` unverified.
