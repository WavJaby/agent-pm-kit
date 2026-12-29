---
name: quota-report
description: Install or refresh the live HTML quota report page and print its path. Use when the user asks for the quota or usage report.
---

# Quota report

Run this command once, as written, with a tool timeout of 10 minutes (the first run parses the full history; later runs with fresh data finish in seconds):

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.mjs"
```

It installs `~/.agent-pm-kit/reports/quota/index.html`, ensures its live and history data files are fresh, and prints the page path. The page updates itself while it is open.

- Reply with the printed path only. On a non-zero exit, reply with its last stderr line instead.
- Do not open a browser or the file, and do not add `--open`: the user opens the path themselves.
- Do not summarise, read or re-check the page in this skill.
- Only the quota chart as a picture was asked for: the same command with `--svg board` (small, few elements) or `--svg full` prints an SVG on stdout from the last data and changes nothing (`--help`: size, theme, language, account).
