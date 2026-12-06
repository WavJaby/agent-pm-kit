# I7 M2 state note

Brief: text split of the rule files into core + 7 modules (evidence I7-preferences), dependents gated by `moduleOn`, rule-modules migration; settle `moduleOn` before setup and the Antigravity body with spaces/parentheses.

## Done

- Rules: `reporting.md`, `writing.md` gone; `rules/modules/{language,reply-shape,source-tags,writing,line-breaks,commits,efficiency}.md` + manifest. Core halves moved: decision-gate Communication (evidence rule R16, grep-the-plan R18), Knowledge layout (W10, W15-W18, W20), roles (destructive -> confirm), execution Processes (wait in turn). R2 (reply_language sentence) retired, R9 agent-pace duplicate dropped, worker.md pointer removed.
- `moduleOn` / `module_on` (parity-tested): no `modules` in setup.json (no setup yet, pre-module record) -> on; recorded -> choice import + in set.
- `recorded_modules()` with no set recorded -> every module (fresh default). compare/apply refuse a pre-module record (choice without modules, or merge) naming `0.1.21_rules_modules`.
- Hooks gated on `language`: lang-check Worker side, session-note "Report to the PM in English", language-note workers sentence.
- `settings`: module-owned keys (attribution <- commits) skipped while off; setup's earlier ops on them reverted (`revert_settings(cfg, only=)`), output `skipped` + `off_reverted`.
- Antigravity: agy include pattern `@\[([^\]]*)\]\(([^)]+)\)` read from agy.exe strings; `)`/line break in the state path refused; spaces + `(` selftested (body captured whole by the pattern). No live agy turn (manager req:38).
- Migration `0.1.21_rules_modules` (runs after `0.1.21_rules_dir` by id order): import -> all, skip -> none, merge -> by picked file + whole core; rules_sha kept so the nudge fires; backup + write_set + restore.
- SKILLs (setup steps 3/5, orchestrator §4 + t3/antigravity refs), CHANGELOG both copies (identical).

## Gates (run)

- CI test job steps: all PASS except: node 246/247 = EPERM temp-dir teardown flake in test_hooks (alone 31/31); `lint_public --selftest` 6 FAIL = pre-existing on HEAD (fixture copy lacks `_paths`, same on `git archive HEAD`); `version_check` FAIL "no [0.1.20] section" = pre-existing (Unreleased section). `npm install` step skipped (no npm); `claude plugin validate` both PASS.
- Mutation-checked: agy `)` guard, settings gating, pre-module refusal.

## Next (M3)

- README module table; selftest guards: manifest == files, core free of module names, every shipped line in exactly one file.
