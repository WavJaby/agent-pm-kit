## Reusable scripts

- Turn repeated, high-return command sequences into maintained scripts: diagnostics, queries, validation, data transforms, synchronisation, benchmark orchestration, stable multi-step workflows. High-return = removes recurring command construction, prevents operator error, standardises evidence, or avoids repeated expensive discovery. Not a one-liner, not a one-off. Extend the existing script instead of writing a near-duplicate.
- Flags for inputs, scope, filters, output detail; concise default output, verbose behind a flag. Mutating or expensive modes are explicit flags; default read-only or dry-run where the workflow permits; mutating modes validate exact targets.
- Language: one the project rules allow. If it names none, ask before adding a tool in a new language.
- No hand-written tool inventory in an instruction file: it names one command that lists them (`tool_inventory.mjs`).
- A rule governing several tools goes where it is read when needed: the docstring of the shared function that defines the quantity; else each tool's own `--help`, repeated verbatim; else a memory or docs file, if it outlives every tool.
- Agent-only tools are skills in the private `.agents` repo, one dir each (`.agents/skills/<name>/`: scripts + SKILL.md), not user-facing. Promote one to tracked code when users, CI or another checkout need it. Keep them thin: domain logic lives in the project package. Never store credentials, or the only copy of evidence, under `.agents/`: it has no remote.
- A skill's SKILL.md listing and description are generated, never written by hand: `tool_inventory.mjs --skill <dir>` creates it, and any SKILL.md holding the tools markers refreshes automatically on `docs-snap` and `worktree_set land` when `.agents/skills/` changes; it names its scripts by root-relative path (`.agents/skills/<name>/x.py`) so the `.claude/skills` copy works.
- Before replacing or deleting an agent-only tool, search the private repos too: the code repo ignores them (`rg --hidden --no-ignore`, or `grep -rn` where `rg` is absent).
- The project rules name the project's own `scripts/` and `.agents/skills/` layout.

## How a runnable tool is written

The shape `tool_inventory.mjs` derives its listing from:

```python
#!/usr/bin/env python
"""Score a classifier on the held-out set with the paper's F1 protocol.

Longer human-facing prose: what it does, how to think about the arms, what the output
means. This is what `--help` prints, and it ships.

Reads: input/dataset/, output/*/runs/*/metadata.json
Default: read-only
"""
```

The same in JavaScript or TypeScript: the header is the first comment of the file, a block or `//` lines, after the `#!` line and any licence or directive lines, before any code. Nothing prints it, so the tool's own `--help` text repeats the purpose and `Default:`.

```js
#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Score a classifier on the held-out set with the paper's F1 protocol.
//
// Reads: input/dataset/, output/*/runs/*/metadata.json
// Default: read-only
```

| where | what | who reads it | derived? |
|---|---|---|---|
| first line | the tool's purpose, **<= 15 words** | the listing, `--help` | yes |
| prose after a blank line | how to use it and how to think about it | people, `--help` | yes |
| **`Reads:`** | the shared data source it reads | the listing, an invocation-time hook | **no** -- most tools read through a shared API, not a path in code |
| **`Default:`** | `read-only` / `dry-run` / `mutating` | the listing, anyone about to run it | **no** -- not inferable at all |

`Default:` answers "what happens if I run this with no flags" -- whether running it is free, not whether it writes:

- **`read-only`** -- a bare run changes nothing. An optional `--report out.json` that writes where you told it to does not disqualify it.
- **`dry-run`** -- it prints a plan and an explicit flag (`--execute`, `--write`, `--apply`, `--download`) makes it act.
- **`mutating`** -- a bare invocation already writes, deletes, downloads, **or takes the GPU**. No fourth "expensive but changes nothing" value.

Also required for discovery, one idea in every language: the file parses its arguments itself and is run directly.

- Python: `if __name__ == "__main__"` and at least one `add_argument`.
- JS/TS (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`): it reads `process.argv` (`Bun.argv`, `Deno.args`) or calls `parseArgs`, and has a `#!` line or a main guard (`if (import.meta.main)`, `if (require.main === module)`), or exports nothing. A thin entry passes `process.argv.slice(2)` to its module; the options are then read from the modules it imports. The bare array handed on (`run(process.argv)`) does not count: that is a hook entry.

`Default:` prints in `--help`: the person running the command needs it first.

**Traps do not go here**: they are hidden notes on the symbol they concern.

Enforced by `tool_inventory.mjs --check`, which exits 1 on: no docstring or header, a first line over the limit, no `Default:`, or a `Default:` outside the three values. Prose style, flag naming and whether `Reads:` applies are left alone.

### A flag the instruction file names and no tool has

`--check` also reads the project's instruction files (root `CLAUDE.md` / `AGENTS.md`, `.agents/AGENTS.md`, `.agents/rules/*.md`; generated `.claude/CLAUDE.md` excluded) and reports every `--flag` inside any **Script inventory** section that no tool defines. A phantom flag reads as a check that runs.

No hand-kept exception list; instead:

- **scope is the inventory section**, so `pytest --basetemp` under a heading about pytest state is not read as a claim about a tool;
- **a backtick span that opens with a command is a command**: `rg --hidden` names ripgrep's flag, not a tool's. Fenced blocks are dropped for the same reason;
- **a sentence saying the flag is gone is believed**.

The skill's own tools count as tools (`docs_drift.mjs --external-root` is legitimate). Skipped under `--staged` (the instruction file is often gitignored and untouched by the commit). ⇒ **nothing runs this automatically** -- wire it into whatever the project already runs at review time.

## Less used tools

- `paper.mjs fetch`: HTTP 403 -> no e-print, use the remote-reader fallback. `outline` follows `\input` order, so an appendix or commented-out section shows where it sits. `tables` is the inventory for a reading subagent: every float. `figures --extract`: text layer, or a rendered PNG for `Read`, through `pdftotext` / `pdftoppm` on PATH; where one is missing it prints the `uv` command that does the same. `fetch` refuses a whole archive that holds a link, a device, an absolute path or `..`, and leaves an existing `source/` as it was.
- `docs_split.mjs` refuses while any id in the file is duplicated. Each section file gets stub frontmatter (`one_line` from its heading, the source's `kind` where the location states none); links inside moved sections follow the new depth; the preamble becomes the set README with index markers. INTO = the source's own directory keeps a `README.md` source in place as the set README. Rewrite scope as `docs_move.mjs`, ledger included: a row naming `<source>#<id>` of a split section -> `<into>/<id>.md#<id>`, the bare source -> the set README.
- `docs_renumber.mjs` refuses to write while any mention in the owning file is unclassified: `--ref` follows the renamed heading, `--keep` stays with the id. `--prefix` when substituting the token would make the heading false.
- `docs_landed.mjs` lists candidates, never verdicts; recall is not promised (a rebased landing whose branch is gone and whose message names nothing of the section stays invisible). A term that matches more than half of the window's commits (and more than one) or is the default branch name is dropped: it cannot single out a commit. Candidates rank by the bits of their terms (log2 of window size over matches). A second code repo is searched when `.external-roots` names it (a git work tree outside `docs/`).
