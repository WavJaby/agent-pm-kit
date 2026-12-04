# Writing style

- Information-dense prose in all text authored or revised (answers, docs, comments, reports, plans, errors, instruction files), any medium, destination, visibility or draft status; only the exceptions below limit it.
- Cut filler, pleasantries, hedging, repetition, self-evident context. Prefer short words, direct statements, fragments, compact lists, ASCII notation (`->`, `+`, `/`, `:`) when clearer than prose.
- Never drop technical meaning: constraints, code, commands, paths, URLs, names, versions, values, required structure. Optimize density, not minimum length: keep reasoning, edge cases, risks, tradeoffs, verification evidence.
- Docs carry only what is needed to use, maintain, or decide. Merge duplicate guidance; keep one representative example.
- Match detail to the reader's decision. Public PRs carry the problem, final change, relevant validation and material limitations; local investigation notes carry chronology, raw logs and exploratory detail. State each fact once; link to durable evidence when needed. No limitation repeated across sections, no abandoned approach retold unless it explains the final tradeoff.
- Exceptions: preserve verbatim material (exact quotations, raw logs, unedited generated output, legal/externally mandated text) and the syntax and meaning of code, identifiers, data, schemas and required templates. Density still applies to editable prose inside those formats -- authored messages, comments, help -- but required API/argument docs stay complete. An exception covers only the constrained span.
- Explicit task requirements and higher-priority instructions override conflicting style rules. Material outside the authorized edit scope stays untouched; these rules never authorize unrelated rewrites or external posting.
- **Never wrap to a column. A line break marks a change of subject, not a length.** Source and markdown alike. Sentences that develop one point stay on **one line**, however long; break only where the next sentence turns to a different thing, at the full stop.
  **Length only hints that a line covers more than one subject:** ~200 characters in source, where a comma or a dash may also carry the break; ~400 in markdown, where only a full stop may. Past it, look for the subject change; none -> leave the line whole. A longer sentence stays whole; a table row, a fenced block or a format with required line breaks never breaks. Git commit bodies keep the 72-character limit (Git).
  **"It was already wrapped at N" is not a reason to keep it**: re-flow it in the same edit. Editors soft-wrap; a hard break as layout is false for every other window width.

## Instruction files

Rules, skills, references, briefs, prompts.

- Keep a line only if an agent without it would act differently: behaviour-changing rules, checklists, commands, paths, keys, thresholds, each with a one-clause reason. A failure that actually happened keeps one line. Cut what a capable agent does anyway, explanations of why a tool exists, history, and anything stated elsewhere.
- Describe the current design only. No transition text ("if it still holds the old X, update it"): existing content is handled by a migration or reported to the user, never by an instruction line.

## Code comments and docstrings

**Scope: everything inside a source file**, docstrings included (also the module docstring `--help` prints). Markdown takes the no-wrapping rule above, not the ~200 ceiling or anything below.

- Engineer shorthand, not prose documentation: dropped words and grammar are fine; ASCII symbols (`->`, `=>`, `+`, `--`, `!`) over connectives.
- Short consecutive sentences share one line.
- Keep: intent, invariants, tradeoffs, non-obvious behavior, the derivation behind a constant, "do not add this back" plus one sentence of mechanism.
- Drop: full-sentence build-up, markdown formatting inside comments, experiment data (belongs in docs), historical narrative, restating clear code.
- Reference direction is docs -> code, never code -> docs: docs may stay uncommitted, so a comment pointing at them dangles in a clone. A comment stands alone and carries the conclusion or derivation; full evidence lives in docs, which cite the code site.
- Docs cite code by file and function/class name (the durable key, so a grep over the docs finds it), plus line number where useful (it may rot).
- A fact attached to *one symbol* -- a measurement, a trap, an approach tried and reverted -- goes in the hidden-notes tree instead, keyed by qualified name and delivered automatically when the file is read or edited. Rules: skill `agent-pm-kit:project-docs`, reference `hidden-notes.md`.
- Short functions get a one-line docstring or none.
- Never strip API/argument docstrings: `--help` and parameter docs are what ships when docs are not published.
