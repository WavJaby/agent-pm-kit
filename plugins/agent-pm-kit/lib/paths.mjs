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
  PAPERS: `${PRIVATE}/papers`,
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  INDEX: `${PRIVATE}/.index.json`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  UNMANAGED: ["reports", NOTES],
  ROOT_MARKERS: [`docs/${NOTES}`, "pyproject.toml", ".git"], // strongest first
});

// The candidate docs/.agent holds the private corpus's own .git: it never marks a project root.
export const isPrivateRepo = (dir) => path.basename(dir) === PRIVATE && path.basename(path.dirname(dir)) === "docs";

/** Nearest dir at or above cwd holding a ROOT_MARKERS entry, skipping docs/.agent candidates; null when none. Mirror of _project.repo_root. */
export function projectRoot(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (!isPrivateRepo(dir) && DOCS_TABLE.ROOT_MARKERS.some((m) => existsSync(path.join(dir, m)))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/** Absolute paths of the docs-layout files of the project at root. prefix "codex-" -> .codex-drift-state. */
export function docsPaths(root, prefix = "") {
  const docs = path.join(root, "docs");
  const notes = path.join(docs, DOCS_TABLE.NOTES);
  return {
    docs,
    privateDir: path.join(docs, PRIVATE),
    handoff: path.join(docs, DOCS_TABLE.HANDOFF),
    notes,
    // notes.py spells these names too; S0a2 moves them into _project.py, then test_parity.py covers them.
    notesIndex: path.join(notes, ".notes-index.json"),
    notesHashes: path.join(notes, ".notes-hashes.json"),
    optIn: path.join(docs, DOCS_TABLE.OPT_IN),
    driftState: path.join(docs, PRIVATE, `.${prefix}drift-state`),
  };
}
