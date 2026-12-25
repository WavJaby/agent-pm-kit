# Development

## CI and checks

- `node-test` runs the source suite, including the tests of the repo tools (`tools/test_repo_tools.mjs`), on Node 22.18 and 26 on all three OSes. `typecheck` and `built-tree` run once on Ubuntu with Node 22.18. `bun-test` builds the plugin and runs the CLI suites under Bun 1.4.3 (`node tools/test_plugin.mjs --built --runtime bun`) on all three OSes. Each Node suite runs up to two test files at a time to give subprocesses time to finish within the hook deadlines.
- `test-linux` runs the browser tests of the quota report in English and zh-TW. `version` checks the full history and `validate` checks the marketplace and plugin with the Claude CLI.
- `node tools/ci_local.ts` runs the CI steps for the local OS and Node, including one shared dependency install for the Node jobs, after its own cases of `tools/test_repo_tools.mjs`. It runs `validate` when `claude` is on PATH.
- `ci` skips pushes to `main` and `0.1.x`: each moves only by fast-forward to a commit whose `ci` passed on a `ci/<name>` branch. `.github/workflows/ci-retry.yml` reruns a failed `ci` run (max 2 extra attempts) only when every failed job is a macOS job that never started (GitHub capacity cancel).
- `node tools/lint_public.ts --history` scans every commit for personal content; `--denylist FILE` adds personal words, one JavaScript regex per line.
- `node tools/version_check.ts` enforces release policy: the plugin version changes only at release, and the released commit is tagged `vX.Y.Z`. Between releases the version stays fixed and plugin notes go under `## [Unreleased]`; a version above the nearest tag passes as a release in preparation, while a lower version fails. `plugins/agent-pm-kit/CHANGELOG.md` needs a section for the manifest version with Added, Fixed and Action needed subsections, and a section for every `v0.1.*` tag, also one tagged on branch `0.1.x`.
- `plugins/agent-pm-kit/CHANGELOG.md` is the only changelog: the installed plugin reads it for update notices, and its release section becomes the release body.
- To run the working tree on your machine: `claude plugin marketplace add <checkout>/plugins` (`plugins/.claude-plugin/marketplace.json`; same marketplace name, so an installed plugin and its options stay). The checkout root is the public marketplace and installs the `release` branch instead.
- Such a checkout does not wait for a version: session hooks key on content, so merged rule changes reach it without a release.
- `.github/workflows/release.yml` runs CI on the tagged commit, builds the distribution and tests that output. `tools/release_branch.ts` checks its Git tree ID again, commits the plugin at `plugins/agent-pm-kit/` with the previous `release` tip as parent (or creates a root commit for the first release), and pushes `release` and `vX.Y.Z-dist` together. A tag below the highest published version leaves `release` alone: it gets only `vX.Y.Z-dist`, its parent the newest distribution below it. A rerun reuses the distribution commit when the tree matches.
- The GitHub Release is created or updated with that version's changelog section after the distribution push succeeds; only the highest published version is marked latest. Release runs of all tags queue, one at a time. Distribution tags are excluded from the release trigger.
- The `release-drift` workflow runs weekly and on demand from Actions. It rebuilds the highest `vX.Y.Z` source tag in its own worktree, compares it using the tool of the branch the workflow runs on, and fails with the changed paths if the tree differs from `release`. Before the first distribution it passes with a message.

## Plugin toolchain (TypeScript sources, bundled at release)

- Node >= 22.18 for development and CI (type stripping runs the `.ts` sources); users need Node >= 22 (`NODE_MIN` in `plugins/agent-pm-kit/lib/node-guard.ts`).
- Install: `npm ci --ignore-scripts`; on a host without npm, `bunx npm@11 ci --ignore-scripts`. No install scripts run: esbuild's platform binary comes from its optional dependency.
- `npm run typecheck` runs strict `tsc --noEmit`. `npm run build` writes `.build/plugin` with per-entry `.mjs` bundles, shared `chunks/`, source maps and release assets. `npm run build:test` builds that tree and runs the hook harness and CLI tests against it.
- `npm run lint` runs Biome (`biome.jsonc`), the one formatter and linter: it fails on a format difference, a lint error or a lint warning. `npm run format` rewrites the format and applies the safe lint fixes.
- `npm run check` = typecheck + lint + `build:test`. `build` and `build:test` exit 1 on any `FAIL` line of their checks (no tracked `.py` outside the test fixtures, entry production, B1.3 path literals, B1.10 `import.meta.url` only in entries, `lib/plugin-root.ts` and bundled packages whose files `WASM_PACKAGES` vendors, `runInWorker` module literals, B1.11 entry imports, N1 guard order and `NODE_MIN` = build target).
- A new entry: add its `.mjs` file; the build bundles every `.mjs` outside `tests/`, and a hook also needs its line in `hooks/hooks.json`. A library module reached through a computed `import()` needs a line in `COMPUTED_IMPORTS` (`tests/test_entries.mjs`).
- Black-box tool tests live in `tests/cli/` and name a tool through `tests/tool.mjs#tool`, never its directory.
- WASM: `lib/plugin-root.ts#WASM_PACKAGES` lists the vendored tree-sitter files; the build copies them and their licences from the pinned dev dependencies to `vendor/tree-sitter/`. `lib/project-docs/lang/index.ts#backendFor` loads a grammar on the first file of its language.

## Release checklist

1. Set `version` in `plugins/agent-pm-kit/.claude-plugin/plugin.json`.
2. In `plugins/agent-pm-kit/CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`; keep Added, Fixed and Action needed subsections (`None.` when empty).
3. Fast-forward `main` only to a commit whose CI passed: push it to `ci/<name>`, wait for green, then push `main` (the `main` push runs no CI).
4. Tag and push that commit with `git tag vX.Y.Z <commit>` and `git push origin vX.Y.Z`. CI, version notes and distribution tests must pass before the release workflow publishes.
5. Do not create a GitHub Release by hand; it would be public before CI passed on its commit.

### A 0.1.x patch beside a newer version

Branch `0.1.x` holds the last 0.1 line. Its patches reach users through that branch and the `-dist` tag, not through the marketplace, which installs `release`.

1. Fix on a branch from `0.1.x`; do steps 1 and 2 above there.
2. Push the commit to `ci/<name>`, wait for green, then fast-forward `0.1.x` to it. The branch keeps its own Python release tools (`tools/*.py`).
3. Tag that commit `v0.1.Z` and push the tag.
4. Copy the `## [0.1.Z]` changelog section to `main`. `node tools/version_check.ts` fails on `main` until it is there, and a newer version tagged without it cannot be released. Merge nothing else back.
