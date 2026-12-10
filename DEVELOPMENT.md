# Development

## CI and checks

- `.github/workflows/ci.yml` has four jobs: `test` runs its checks on 4 cells (Ubuntu 3.11 and 3.13, Windows 3.11, macOS 3.13); `test-linux` runs once on Ubuntu 3.13: the headless-browser checks of `quota_report_check.py` (en and zh-TW; about 10 min per run on macOS, 50 browser starts each) and the Linux-only tests; `version` runs once on Ubuntu (`version_check.py`, full history); `validate` runs once on Ubuntu (installs the Claude Code CLI, then validates the marketplace and the plugin). `tools/ci_local.py` runs the steps of `test`, `test-linux` and `version` locally, and `validate` when `claude` is on PATH, after its own selftest. It also runs `LOCAL_STEPS` (typecheck, build, built tree) when `node_modules` exists; no `ci.yml` job runs them yet.
- `ci` skips pushes to `main`: `main` moves only by fast-forward to a commit whose `ci` passed on a `ci/<name>` branch. `.github/workflows/ci-retry.yml` reruns a failed `ci` run (max 2 extra attempts) only when every failed job is a macOS job that never started (GitHub capacity cancel).
- `python tools/lint_public.py --history` scans every commit for personal content; `--denylist FILE` adds personal words, one regex per line.
- `python tools/version_check.py` enforces release policy: the plugin version changes only at release, and the released commit is tagged `vX.Y.Z`. Between releases the version stays fixed and plugin notes go under `## [Unreleased]`; a version above the nearest tag passes as a release in preparation, while a lower version fails. `plugins/agent-pm-kit/CHANGELOG.md` needs a section for the manifest version with Added, Fixed and Action needed subsections.
- `plugins/agent-pm-kit/CHANGELOG.md` is the only changelog: the installed plugin reads it for update notices, and its release section becomes the release body.
- A checkout that follows the repository (a `directory` marketplace or development clone) does not wait for a version: session hooks key on content, so merged migrations and rule changes reach it without a release.
- `.github/workflows/release.yml` is the only release path. On a `v*` tag push it runs CI on the tagged commit, then creates or updates the GitHub Release with that version's changelog section only if CI passes.

## Plugin toolchain (TypeScript sources, bundled at release)

- Node >= 22.18 for development and CI (type stripping runs the `.ts` sources); users need Node >= 22 (`NODE_MIN` in `plugins/agent-pm-kit/lib/node-guard.ts`).
- Install: `npm ci --ignore-scripts`; on a host without npm, `bunx npm@11 ci --ignore-scripts`. No install scripts run: esbuild's platform binary comes from its optional dependency.
- `npm run typecheck` (`tsc --noEmit`, strict); `npm run build` writes `.build/plugin` (release tree: per-entry `.mjs` bundles, shared `chunks/`, `.map` files, no `.ts`, no tests); `npm run build:test` writes `.build/plugin-test` (sources and tests with the entries replaced by their bundles) and runs the tests on it.
- `npm run check` = typecheck + `build:test`. `build` and `build:test` exit 1 on any `FAIL` line of their checks (entry production, B1.3 path literals, B1.10 `import.meta.url` ratchet, B1.11 entry imports, N1 guard order and `NODE_MIN` = build target).
- A new entry: list it in `hooks/hooks.json` or `tools/build_plugin.ts` (`CLI_ENTRIES`); a library module reached through a computed `import()` needs a line in `COMPUTED_IMPORTS` (`tests/test_entries.mjs`).

## Release checklist

1. Set `version` in `plugins/agent-pm-kit/.claude-plugin/plugin.json`.
2. In `plugins/agent-pm-kit/CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`; keep Added, Fixed and Action needed subsections (`None.` when empty).
3. Fast-forward `main` only to a commit whose CI passed: push it to `ci/<name>`, wait for green, then push `main` (the `main` push runs no CI).
4. Tag and push that commit: `git tag vX.Y.Z <commit>`, `git push origin vX.Y.Z`. The release workflow reruns CI and publishes nothing if CI fails, the changelog section is missing, or `plugin.json` names another version.
5. Do not create a GitHub Release by hand; it would be public before CI passed on its commit.
