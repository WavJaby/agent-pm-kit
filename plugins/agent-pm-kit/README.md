# agent-pm-kit

Unofficial, not affiliated with T3 Code or T3 Tools, Inc.

**Your AI office: you decide, the PM plans, workers ship.** agent-pm-kit turns one Claude Code session into a project manager that splits work, routes each task to the right model and account, and lands the results. It provides PM and worker rules with briefs, roles and reporting limits; model and effort routing by task kind; quota sampling and per-account pacing across subscription windows; context-cap bands and a clean-point PM compact in T3 Code; a project-docs corpus with an item ledger and drift checks; and personal memory shared across configured Claude Code, Codex and Antigravity environments.

## Install

```sh
claude plugin marketplace add WavJaby/agent-pm-kit
claude plugin install agent-pm-kit@agent-pm-kit
```

Then start a new Claude Code session and run `/agent-pm-kit:setup`. Setup writes nothing without your approval.

## More

Requirements, settings, updates and removal: [INSTALL.md](https://github.com/WavJaby/agent-pm-kit/blob/main/INSTALL.md). Feature support and the project overview: [README](https://github.com/WavJaby/agent-pm-kit#readme). Release notes: [CHANGELOG.md](https://github.com/WavJaby/agent-pm-kit/blob/main/plugins/agent-pm-kit/CHANGELOG.md).

License: [MIT](https://github.com/WavJaby/agent-pm-kit/blob/main/LICENSE).
