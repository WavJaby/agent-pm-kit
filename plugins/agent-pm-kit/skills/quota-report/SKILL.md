---
name: quota-report
description: Write the HTML quota report (used %, spend, %/$ fits, forecasts per account and platform) in the configured reply language and print the written file path. Use when the user asks for the quota or usage report.
---

# Quota report

Run this command once, as written, with a tool timeout of 10 minutes (the first run parses the whole history: minutes, later runs under one):

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.mjs"
```

It writes one self-contained HTML file under `~/.agent-pm-kit/reports/` and prints its path. Page language: the configured reply language when it is English or Chinese (Traditional; any `zh*`); any other language -> English, and the page says so.

- Reply with the printed path only. On a non-zero exit, reply with its last stderr line instead.
- Do not open a browser or the file, and do not add `--open`: the user opens the path themselves.
- Do not summarise, read or re-check the page in this skill.
