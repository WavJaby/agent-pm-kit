# req317-s4-why state

Status: S4 implementation and manager-approved trust-cap change are complete; required gate is 42/43.

Done: pick rows and 30-minute pick/dispatch matching; optional dispatch reason; legacy null-field compatibility with null-field removal; Role/Kind reminders; Antigravity text; Neon/Hydrogen `route.trust` caps set to `max`; changelog and tests.

Gate: `uv run --no-project --quiet tools/ci_local.py --task req317-s4-why` -> `ci: 42/43 pass in 9m04s`.

Next: PM decision on a one-line fix to out-of-scope `quota_status.py`. Check 27 reports its first docstring line is 23 words, over the inventory limit of 15. Rerun the gate after that decision.

No `quota_status.py` change made.
