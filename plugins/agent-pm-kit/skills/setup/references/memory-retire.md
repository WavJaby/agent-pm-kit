# Retire memory/ (migration 0.1.32_memory_retire, guided)

PM playbook, one project at a time, run only after the manager approves it for that project. `migrate.py apply` prints this file's path and changes nothing.
`M` = `<plugin>/migrations/0.1.32_memory_retire.py`; `P` = the project root; `L` = the decision list (JSON, written to `P/.tmp/pm/memory-retire.json`).

`memory/` is a retired kind: its entries are homed by the fact-home table (skill project-docs, "Where a fact goes") and the directory moves to `archive/legacy/memory/` as-is. Nothing is deleted.

1. `python -I <plugin>/tools/migrate.py plan 0.1.32_memory_retire --project P`: one row per entry: status, one_line, code citations, linked requests, inbound links, proposed home.
2. Judge each entry, first rule that fits:
   1. retracted (`! RETRACTED`), `status: superseded` or `unknown` -> `archive`.
   2. every code citation covered by one module doc (the most specific one) -> `module`: one decision line there, plus a link to `archive/legacy/memory/<id>.md`.
   3. citations spread over several modules under a common ancestor with its own module doc -> `module` (the ancestor doc).
   4. a linked request and no single module -> PM proposes `rule` or `module`; the line cites `req:<n>`.
   5. no citation, no request -> PM proposes `rule` / `personal` / `note` / `archive` from the text. Text never decides `rule` alone: a rule change needs the manager's yes.
   A fact neither a rule nor a request decision (root-spanning): shown to the manager one by one, not homed here.
3. Write `L`: `{"<key>": {"home": "<archive|module|rule|note|personal>", "to": "<path under P, or null for archive>"}}`, key = the plan row's first column (e.g. `memory/M2.md`). Show the table and `L` to the manager; write nothing until he approves (edits included).
4. Write each home's text (`module`, `rule`, `note`, `personal`): one decision line or rule line, plus the link to `archive/legacy/memory/<id>.md`. A measurement restates its date, host and build. Rule text goes to the private rule file (`.agents/rules/`, generated into `.claude/CLAUDE.md`).
5. `python -I M P L`: refuses (exit 1, names each problem) unless every entry has a home and every non-archive target is a file under P. Then moves `memory/` (its `README.md` too) to `archive/legacy/memory/` and `archive/memory/` to `archive/legacy/memory/archive/` (docs_move rewrites inbound links). A `memory/` holding only `README.md`: `L` is `{}`. No ledger write, no deletion.
6. In `P`: `uv run <plugin>/skills/project-docs/tools/docs_readme.py --write`: the move leaves `docs/.agent/README.md` (and the other indexes) listing the retired dirs; the move itself regenerates none.
7. Verify: `python -I <plugin>/tools/migrate.py list --project P` no longer lists 0.1.32; `docs_drift.py` shows no new finding in the homed docs. Commit `docs/.agent` (a private repo) and each rule repo as its own commit.
