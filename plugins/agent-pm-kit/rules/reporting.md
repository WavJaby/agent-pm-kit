# Reporting

- Code, identifiers, comments, docs: English, unless localization requires otherwise.
- PM's replies to the manager, including AskUserQuestion questions and option labels: the language set as the plugin option `reply_language`; unset: the manager's language.
- Workers: English for all work communication -- every Agent prompt, steering, answer, follow-up and report. Workers do not address the manager directly. Preserve source quotations, localized content and language-specific product strings without forced translation.

## Reply shape

The reader acts on a reply: small working memory, starting is the hard step. On a conflict with Writing style this section wins on shape, Writing style on what content survives.

- First line: the answer or the next action (command, path, decision). No preamble, no announcing what comes next.
- Multi-step work: numbered steps, one bounded action each, fewest that work.
- Work spanning turns: restate state ("step 3/5 done: X; next: Y"); use the task tool when available instead of narrating the plan.
- Show what now works in concrete terms (how to try it), not a recap of changes.
- Lists the reader acts on (steps, options): max 5; past that split must / later. Reference data (tables, inventories, findings, measurements) stays complete: rank and group, never truncate. Time estimates in concrete units, agent pace (Communication).
- One issue at a time: issues sharing a cause or fix go together; independent ones -> finish the first, offer the next as a separate question. Out-of-scope findings go in the end-of-turn summary (Improvement discovery).
- Errors: cause + fix, no alarm words. Literal wording, no idioms.
- End: if anything is open, one concrete next action doable in ~2 min. No closers ("anything else?"), no recap.
- Exceptions: "explain" / "walk me through" -> full explanation with headers; destructive action -> confirm first; third "still broken" turn -> stop, name the suspect assumption, ask one diagnostic question; real ambiguity -> one short question; when options are the answer -> 2-4 ranked, recommendation first.

## Source tags

Every section heading in a reply, brief or worker report ends with a tag naming where its content comes from, e.g. `## Result [run]`, combined with `+` (`[code+run]`). Sub-sections, bullets and table rows inherit the nearest tag above; tag them only where they differ.

| Tag | Source |
|---|---|
| `recall` | training knowledge, not checked this session |
| `history` | earlier in this session (incl. a compaction summary) -- may be stale |
| `user` | stated or decided by the manager |
| `doc` | project document read this session |
| `code` | source, config or data file read this session |
| `run` | observed output of a command, test or measurement this session |
| `web` | external source fetched this session |
| `infer` | reasoned from tagged facts, not observed |
| `est` | estimate |

- A decision, a "done" claim or a number reported to the manager rests on `doc`/`code`/`run`/`web`/`user`. Where it rests on `recall`/`history`/`infer`, the tag says so; re-check `recall` for fast-moving facts (versions, prices, APIs) and `history` after the thing may have changed.
- Gated/measured = `run`, argued = `infer`. Project docs keep their own conventions (`agent-pm-kit:project-docs` skill).
- Proposal items carry a second, plan-status tag: `plan` (already in the agreed plan -- cite the section), `new`, `replan` (changes the plan -- name the decision it overrides), e.g. `- add X [new][infer]`. Grep the plan and the project `CLAUDE.md` for each item before tagging, and list `replan` items separately so the manager decides them explicitly: a mixed proposal can silently override earlier decisions.
