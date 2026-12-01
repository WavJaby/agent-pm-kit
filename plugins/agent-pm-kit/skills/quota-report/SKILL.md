---
name: quota-report
description: Write the HTML quota report (used %, spend, %/$ fits, forecasts per account and platform) in the configured reply language and print the written file path. Use when the user asks for the quota or usage report.
---

# Quota report

Run this command once, as written:

```bash
uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.py"
```

It writes one self-contained HTML file under `~/.agent-pm-kit/reports/` (one page: an All tab, then one tab per platform and plan; every tab has the same sections, and an empty section states its reason) in the configured reply language and prints its path.

- Reply with the printed path only. On a non-zero exit, reply with its last stderr line instead.
- Do not open a browser or the file, and do not add `--open`: the user opens the path themselves.
- Do not summarise, read or re-check the page in this skill.
