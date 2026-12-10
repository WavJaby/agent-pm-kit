# STATE req319-split-build -> migration round

Spec: `E:/MyProjects/agent-pm-kit/docs/.agent/plan/plugin/req319-rule-split.md` D1, D2, D5 "Final form". Paths below are relative to `plugins/agent-pm-kit/`.

## Design (built)

- Shipped core rules `rules/{shared,pm,worker}/*.md`; modules stay `rules/modules/*.md`, installed into the dir of their `binds` (all -> shared, pm -> pm, workers -> worker).
- Installed name `"<audience>/<stem>"` (setup.json `installed`, `rules`, `keep`, platform `rules`); copy `<state>/rules/<audience>/<stem>.md`.
- Claude link `<config>/rules/agent-pm-kit` -> `<state>/rules/shared`; a link to the pre-split target `<state>/rules` still counts as ours. Codex override + Antigravity files: shared/ only.
- Baseline = `rules/shared/role-rules.md` (was `zz-baseline.md`; the draft's build.py still writes the old name). Own heading, names both dirs, says the role text may come before or after it: no load order assumed.
- `pre_split(rec)` (tools/setup.py) = `preSplit(rec)` (lib/rules.mjs): a recorded name without "/". compare/apply refuse, sync / codex_sync / staleCopies leave the old copies alone.
- `hooks/role-rules.mjs` (SessionStart matcher `startup|clear|compact`, not resume): PM -> pm/, Worker -> worker/. Silent: rules not imported, config dir without the link (`claudeImported`, lib/modules.mjs), pre-split.
- One PM note, not two as D2 says: 7.5K of 9K characters. `fitRules` names what does not fit by path in a last line, so a long kept file costs one read.
- `workerRules(root, state, rec, {reached, on})` (lib/rules.mjs) serves the native agent note and the `--worker-note` paste: worker/, + shared/ when the platform's global rules do not reach the worker. Pre-split: reached -> nothing (old global set holds worker.md), else the flat worker.md + flat worker-binding modules, else the shipped rules.
- `agents/*.md`: no `omitClaudeMd`.

## Done and passing

setup selftest (about 150 s: run it in the background), test_modules, test_hooks; test_parity rulesSha / setUnchanged / preSplit. Sizes through the real hooks (default modules): shared 20,131; PM note 7,526; T3 worker note 5,508 + session-note 887; native agent note 6,540.

## Next

1. `migrations/0.1.25_rules_split.py` (global; name = `SPLIT_MIGRATION`, tools/setup.py:84). Pending = `S.pre_split(rec)` or a group link -> `<state>/rules`.
   - Back up setup.json + `<state>/rules/**` + platform files.
   - Move kept flat files: module -> its dir; personal-memory -> `pm/`; a core file the split cut in parts -> whole to `shared/<stem>.md`, stays kept, and the plan output warns about lines that repeat beside the shipped parts (PM decision). worker -> `worker/worker.md`. Added flat files -> `shared/`.
   - Delete the installed flat copies, rewrite the recorded names, then `S.apply(cfg, choice)` + `S.platform_apply(p, "import")` per imported platform.
   - Failure -> `S.restore(bdir)` + relink the old targets. The record must not hold split names before the Codex override and Antigravity files are rewritten or restored: `reached` trusts the record.
   - `migrations/0.1.19_rules_dir` must call `S.link_rules(dirs, target=S.installed_dir())`.
2. Tests: test_migrate (RulesDir, RulesModules, new split class), test_update.mjs:320 (`rules/worker.md`), and any the full run shows.
3. Docs: `rules/worker.md` -> `rules/worker/worker.md`, role table now `rules/shared/roles.md`: skills/delegation-orchestrator/SKILL.md:8/:95, references antigravity.md, claude-code.md:8 (also check its CLAUDE.md-omitted text), t3.md:13; scripts/dispatch_cost.py:57 comment; setup SKILL.md; INSTALL.md:20/38; CHANGELOG Unreleased (Action needed: migration 0.1.25_rules_split). test_parity `SkillText.test_named_paths_exist` fails (8 subtests) until then.
4. Merge local main, gate: `uv run --no-project --quiet tools/ci_local.py --task req319-split-build`. Delete this file before landing.

## Traps

- Files are CRLF in the worktree: edit scripts must read with universal newlines and write `\r\n`.
- Never derive an expectation from the code under test: setup selftest has `spec_core`, `fresh_installed`, `tree_md`, `SPEC_DIRS`; test_hooks has `SPLIT_SET`, `installSplit`, `installFlat`.
- A record without `installed` falls back to `rules` / `modules` names, which are flat: it is pre-split by definition.
- While the migration is pending, bootstrap's setup nudge still says to run setup, which refuses naming the migration: check that the two notices read well together.
- A session started before the migration and resumed after it has no role text in its transcript; the baseline line covers it (one read).
