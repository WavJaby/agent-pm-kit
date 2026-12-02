// Paths shared by every node entry point. NAME and the state root exist a second time in scripts/_paths.py; tests/test_parity.py holds them equal.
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
