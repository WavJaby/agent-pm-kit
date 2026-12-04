// Paths shared by every node entry point. NAME and the state root exist a second time in scripts/_paths.py; tests/test_parity.py holds them equal.
// The docs table (DOCS_TABLE, projectRoot, docsPaths) exists a second time in skills/project-docs/tools/_project.py; the same test holds it equal.
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const NAME = "agent-pm-kit";
export const home = () => os.homedir();
// Per OS user, not per config dir: log, account policy and registrations describe all accounts together, and plugin data would be deleted on uninstall.
export const stateRoot = () => path.join(home(), "." + NAME);
export const accountsFile = () => path.join(stateRoot(), "accounts.json");
// Same name as _paths.LOG (written by the usage-sample task); pace's silent-without-log gate depends on it.
export const usageLog = () => path.join(stateRoot(), "usage-log.jsonl");
// Hook failure rows (lib/hook-errors.mjs) and the mark of the last SessionStart report; per OS user, like the log.
export const hookErrorLog = () => path.join(stateRoot(), "hook-errors.log");
export const hookErrorMark = () => path.join(stateRoot(), "cache", "hook-errors.mark");
// Config dir the CLI resolves for env: CLAUDE_CONFIG_DIR made absolute (the CLI does no '~' expansion), else ~/.claude. One rule for account.mjs and statusline.mjs.
export const claudeDir = (env = process.env) => (env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home(), ".claude"));

// Docs layout, the JS half of _project.py's table. Values are docs-relative posix paths: docs/ is the corpus root, docs/.agent/ the private half (its own local git repo).
// test_parity.py compares the whole object: a key added here needs its Python name in _project.py. PUBLIC_KINDS is sorted for that comparison.
const PRIVATE = ".agent";
const NOTES = `${PRIVATE}/hidden-note`;
export const DOCS_TABLE = Object.freeze({
  PRIVATE,
  PUBLIC_KINDS: ["index", "reference"],
  PLAN: `${PRIVATE}/plan`,
  HANDOFF: `${PRIVATE}/HANDOFF.md`,
  NOTES,
  NOTES_INDEX: `${NOTES}/.notes-index.json`,
  NOTES_HASHES: `${NOTES}/.notes-hashes.json`,
  PAPERS: `${PRIVATE}/papers`,
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  INDEX: `${PRIVATE}/.index.json`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  UNMANAGED: ["reports", NOTES],
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"], // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
});

// Suffixes of every language backend (tools/_lang.py). The hooks cannot import Python: this is their mirror of _lang.source_suffixes().
// Not a DOCS_TABLE key: that table mirrors _project.py key for key.
export const SOURCE_SUFFIXES = Object.freeze([".py", ".java"]);

// The candidate docs/.agent holds the private corpus's own .git: it never marks a project root. Nor does anything at or below docs/.agent.
export const isPrivateRepo = (dir) => path.basename(dir) === PRIVATE && path.basename(path.dirname(dir)) === "docs";

// Nearest dir at or above cwd holding one of markers (names relative to that dir); null when none. Dirs at or below the topmost docs/.agent on the chain are the corpus:
// never candidates. bound: the search stops after that dir (inclusive); null = the whole chain.
export function findRoot(cwd, markers, bound = null) {
  const chain = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    chain.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  const dirs = chain.slice(chain.findLastIndex(isPrivateRepo) + 1);
  const scope = dirs.slice(0, bound ? dirs.indexOf(bound) + 1 : dirs.length);
  return scope.find((dir) => markers.some((m) => existsSync(path.join(dir, m)))) ?? null;
}

// One key for every tool, [corpus, repo, project] = ROOT_MARKERS. The nearest .git that is not the corpus's own is the repo; it bounds the corpus search:
// the nearest docs/.agent inside it, else the repo. No repo above cwd: the nearest docs/.agent, else the nearest pyproject.toml. Mirror of _project.repo_root.
export function projectRoot(cwd) {
  const [corpus, repo, project] = DOCS_TABLE.ROOT_MARKERS;
  const git = findRoot(cwd, [repo]);
  return findRoot(cwd, [corpus], git) ?? git ?? findRoot(cwd, [project]);
}

// A lock this old outlived its holder. = _paths.LOCK_STALE_S (seconds) in skills/delegation-orchestrator/scripts/_paths.py; test_parity holds them equal.
export const LOCK_STALE_MS = 60_000;

/** Absolute paths of the docs-layout files of the project at root. prefix "codex-" -> .codex-drift-state. */
export function docsPaths(root, prefix = "") {
  const docs = path.join(root, "docs");
  const notes = path.join(docs, DOCS_TABLE.NOTES);
  return {
    docs,
    privateDir: path.join(docs, PRIVATE),
    handoff: path.join(docs, DOCS_TABLE.HANDOFF),
    notes,
    notesIndex: path.join(docs, DOCS_TABLE.NOTES_INDEX),
    notesHashes: path.join(docs, DOCS_TABLE.NOTES_HASHES),
    optIn: path.join(docs, DOCS_TABLE.OPT_IN),
    driftState: path.join(docs, PRIVATE, `.${prefix}drift-state`),
  };
}
