# Writing style

- Information-dense prose in all text authored or revised (answers, docs, comments, reports, plans, errors, instruction files), any medium, destination, visibility or draft status; only the exceptions below limit it.
- Cut filler, pleasantries, hedging, repetition, self-evident context. Prefer short words, direct statements, fragments, compact lists, ASCII notation (`->`, `+`, `/`, `:`) when clearer than prose.
- Never drop technical meaning: constraints, code, commands, paths, URLs, names, versions, values, required structure. Optimize density, not minimum length: keep reasoning, edge cases, risks, tradeoffs, verification evidence.
- Docs carry only what is needed to use, maintain, or decide. Merge duplicate guidance; keep one representative example.
- Match detail to the reader's decision. Public PRs carry the problem, final change, relevant validation and material limitations; local investigation notes carry chronology, raw logs and exploratory detail. No limitation repeated across sections, no abandoned approach retold unless it explains the final tradeoff.
- Exceptions: preserve verbatim material (exact quotations, raw logs, unedited generated output, legal/externally mandated text) and the syntax and meaning of code, identifiers, data, schemas and required templates. Density still applies to editable prose inside those formats -- authored messages, comments, help -- but required API/argument docs stay complete. An exception covers only the constrained span.
- Explicit task requirements and higher-priority instructions override conflicting style rules. Material outside the authorized edit scope stays untouched; these rules never authorize unrelated rewrites or external posting.

## Instruction files

Rules, skills, references, briefs, prompts.

- Keep a line only if an agent without it would act differently: behaviour-changing rules, checklists, commands, paths, keys, thresholds, each with a one-clause reason. A failure that actually happened keeps one line. Cut what a capable agent does anyway, explanations of why a tool exists, history, and anything stated elsewhere.

## Code comments and docstrings

Scope: everything inside a source file, docstrings included (also the module docstring `--help` prints).

- Engineer shorthand, not prose documentation: dropped words and grammar are fine; ASCII symbols (`->`, `=>`, `+`, `--`, `!`) over connectives.
- Keep: intent, invariants, tradeoffs, non-obvious behavior, the derivation behind a constant, "do not add this back" plus one sentence of mechanism.
- Drop: full-sentence build-up, markdown formatting inside comments, restating clear code.
- Short functions get a one-line docstring or none.
