# Retiring a claim

Retrieval does not fix a superseded claim: the document is found and is wrong when read alone. A retraction recorded only in the retracting document leaves every stating document quotable. Where a fact goes: SKILL.md, "Where a fact goes".

## Mark it where it is claimed

**The marker goes inline, at the claim, not in frontmatter** -- status is per claim; one file often has a retired half and a live half. Fixed prefixes, so a plain string search finds every one: `! SUPERSEDED <date> by <id>` (true then, a later decision replaced it; follow with the current rule or the pointer), `! RETRACTED` (the claim was wrong), `! UNKNOWN` (known bad, no established replacement):

```markdown
! RETRACTED <date> -- "aggregate latency declines monotonically 2->16".
  Valid: measured <date>, this host, pre-refactor build.
  Superseded by: [route module doc](../reference/route/README.md). Do not quote.
  Checked: the plan (already struck), [the quota doc](../reference/quota/README.md) (chain updated), [the model ladder](../reference/route/ladder.md) (demoted).

! UNKNOWN <date> -- the 2.67 GiB figure is wrong (actual ~5.5 GiB); no
  re-measurement on the current build. Do not quote either number.
```

- `Valid:` -- the claim's own validity window (expiry, not error).
- `Superseded by:` -- the reader's next step.
- `Checked:` -- **load-bearing**: a retraction is finished only when every document that reasoned *from* the claim has been visited and marked; without it a completed closure looks like an abandoned one.

**A file carrying a retraction says so in its `one_line`**: the generated index is what a reader scans before opening anything.

! **fails at extraction, not at writing**: extraction copies a measurement's conclusion and drops its scope ("on this host", "pre-refactor build"). An extracted measurement (decision line, note, record) restates its own date/host/build in its first sentence, not a reference back.

! **when a claim is retracted, enumerate the dependent documents by hand; do not search for the retracted term.** The dangerous dependants have no lexical overlap -- a document that had quoted the number would already be citing its source.

! **a correction reaches the file it is written in, and no further.** Retracting a claim in a widely-cited document owes an explicit list of dependants, not a note.
