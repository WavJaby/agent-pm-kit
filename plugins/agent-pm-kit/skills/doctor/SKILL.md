---
name: doctor
description: Checks this agent-pm-kit install (prerequisites, plugin manifest, hook errors, migrations, rules per platform, config links, scheduled jobs, personal store, worker harnesses, routing, quota sampler, other plugins). Each check passes, warns, fails or is not tested, with a proposed fix; a fix runs only on your yes. Run when something looks wrong or to file an install report. Run only when the user invokes /agent-pm-kit:doctor.
disable-model-invocation: true
---

# agent-pm-kit doctor

Talk to the user in the reply language the language hook names; none named: the language the user writes in.

**Every fix follows [the setup skill's update protocol](../setup/references/update-protocol.md)**: the user's content is reported with a proposed action; only the user's choice is written.

Tool, called `D` below:

```
node "${CLAUDE_PLUGIN_ROOT}/skills/doctor/scripts/doctor.mjs"
```

## Sweep

1. Ask once whether to include one quota poll of this account (`--probe-poll`: starts `claude -p` once, no model call). Run `D [--full] [--probe-poll] --md <temp dir>/agent-pm-kit-report.md`; stdout is the result JSON.
2. Summary first: counts per status; every `warn` / `fail` row: id, reason, and its fix (`offer`: "I can do this on your yes"; `report`: what the user would change, and the owner).
3. Insert `### Possible conflicts (agent's view)` right after the `## Conflicts` block of the report file, before `## Checks`. First line: this is your reading of the skill texts, not a measurement. Then one line per other skill or plugin loaded in this session that overlaps agent-pm-kit: name + overlap (same trigger domain, contradicting instructions, the same hook event doing the same job). None -> `- none seen`.
4. Read the report yourself; anything personal the redaction left -> remove it from the file and say so. Show it in full, plugin and skill names included.
5. Ask: file it as a public GitHub issue? Only on an explicit yes: `D file-report <file>` (`gh issue create --label install-report`; without gh, or when gh fails, it prints a prefilled issue URL). No: say where the file is.
6. Per `offer` row the user accepts: run its action as given (backup first where the action names one), then `D --check <id>` and show status before -> after. `report` rows: never edited by you unless the user names the exact change, for this run only.

Failed selftests are reported, not fixed here. Other accounts' config dirs: `D --config-dir <dir> --check rules-claude` per dir the user names.
