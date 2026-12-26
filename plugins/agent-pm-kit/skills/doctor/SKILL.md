---
name: doctor
description: Checks this agent-pm-kit install (prerequisites, plugin manifest, hook errors, rules per platform, config links, scheduled jobs, personal store, worker harnesses, routing, quota sampler, other plugins). Each check passes, warns, fails or is not tested, with a proposed fix; a fix runs only on your yes. Run when something looks wrong or to file an install report. Run only when the user invokes /agent-pm-kit:doctor.
disable-model-invocation: true
---

# agent-pm-kit doctor

Invoked with no words: ask whether the user wants a full check (Sweep) or has something that looks wrong (By hand). Words given: By hand with them.

Talk to the user in the reply language the language hook names; none named: the language the user writes in.

**Every fix follows [the setup skill's update protocol](../setup/references/update-protocol.md)**: the user's content is reported with a proposed action; only the user's choice is written. Files still in an old `0.1.x` layout are not read: how they look and how to convert them is in [the setup skill](../setup/SKILL.md#2-backup-then-01x-layouts).

Tool, called `D` below:

```
node "${CLAUDE_PLUGIN_ROOT}/skills/doctor/scripts/doctor.mjs"
```

## Sweep

1. Ask once whether to include one quota poll of this account (`--probe-poll`: starts `claude -p` once, no model call). Run `D [--full] [--probe-poll] --md <temp dir>/agent-pm-kit-report.md`; stdout is the result JSON.
2. Summary first: counts per status; every `warn` / `fail` row: id, reason, and its fix (`offer`: "I can do this on your yes"; `report`: what the user would change, and the owner).
3. Insert `### Possible conflicts (agent's view)` right after the `## Conflicts` block of the report file, before `## Checks`. First line: this is your reading of the skill texts, not a measurement. Then one line per other skill or plugin loaded in this session that overlaps agent-pm-kit: name + overlap (same trigger domain, contradicting instructions, the same hook event doing the same job). None -> `- none seen`.
4. Read the report yourself (including `## Debug facts`); anything personal the redaction left -> remove it from the file and say so. Show it in full, plugin and skill names included.
5. Ask: file it as a public GitHub issue? Only on an explicit yes: `D file-report <file>` (`gh issue create --label install-report`; without gh, or when gh fails, it prints a prefilled issue URL). No: say where the file is.
   Output `followed: true`: tell the user that a later session start names a reply or the closing of the issue (read from GitHub's public API, at most every 6 h). A prefilled URL (`filed: null`): its issue number is unknown, so ask the user once for the link of the submitted issue and run `D track-issue <URL>`, also for an issue filed by hand; no link: it is not followed, do not ask again.
6. Per `offer` row the user accepts: run its action as given (backup first where the action names one), then `D --check <id>` and show status before -> after. `report` rows: never edited by you unless the user names the exact change, for this run only.

Failed selftests are reported, not fixed here. Other accounts' config dirs: `D --config-dir <dir> --check rules-claude` per dir the user names.

## By hand

Run in this session; never dispatch to a worker.

1. Ask what the user saw: the flow, the message or the missing effect, and since when (one question; skip what the command already said).
2. Run `D --list-checks` and map the symptom to its tags; run `D --symptom <tags>` (add `--since <ISO>` when the start time is known).
3. Form one cause from the `warn` / `fail` rows, tagged with its evidence (`trace`: a file real sessions wrote; `check`: a tool's live answer); if several fit, rank them and test the first.
4. Propose that row's fix: `offer` -> run it only on the user's yes (backup first where the action names one); `report` -> show the item, its owner and the change the user would make.
5. Re-run the same ids with `D --check <ids>` (`hook-errors`: add `--since <time of the fix>`, its log keeps the old rows) and show status before -> after; if still failing, try the next candidate within the tagged rows, then step 6.
6. If every tagged row passes and the symptom stays, run `D` once (a mistagged symptom); if still nothing, offer the install report as an issue draft: run `D --symptom <tags> --md <temp dir>/agent-pm-kit-report.md`, insert `## Observed symptom` right after the header lines (the user's words, their steps, and the evidence list: `hook-errors` rows, the row ids that ran, session ids, never transcript contents), then follow Sweep steps 4-5.
