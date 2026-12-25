// SPDX-License-Identifier: MIT
// One bounded run of the unmodified agy CLI: its command line, environment and failure texts. agy's sign-in is never read, refreshed or sent.
import fs from "node:fs";
import path from "node:path";
import { home, stateRoot } from "../paths.ts";
import { runBounded } from "../run-tool-core.ts";
import { cmdArgv } from "../which.ts";
import { agyPath } from "./antigravity-setup.ts";

const ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" }; // only "true" works (agy 1.5.16); else each run starts a detached updater (a console window on Windows)
export const AGY_TIMEOUT_S = 40; // backstop above agy's 30 s print bound (/usage); `agy models` answers in a few seconds. The sample job's own bound for its sampler (50 s) sits above it

/** agy absent, not startable, out of time or failed. */
export class AgyError extends Error {}

/** stdout of one run, no retry. argsOf gets the file for agy's own log, <state>/cache/antigravity/<logName>. agy's stderr is never shown: it may hold account data. */
export async function runAgy(argsOf: (log: string) => string[], logName: string, boundS = AGY_TIMEOUT_S): Promise<string> {
  const agy = agyPath(),
    dir = path.join(stateRoot(), "cache", "antigravity");
  if (!agy) throw new AgyError("agy not found (tools.json, PATH, installer directory)");
  const argv = cmdArgv(agy, argsOf(path.join(dir, logName)));
  if (!argv) throw new AgyError("agy not runnable (a quote or % in a path)");
  fs.mkdirSync(dir, { recursive: true });
  const r = await runBounded(argv, { cwd: home(), timeoutMs: boundS * 1000, env: { ...process.env, ...ENV }, windowsVerbatimArguments: argv[0] !== agy });
  if (r.timedOut) throw new AgyError(`agy did not finish within ${boundS} s`);
  if (r.error !== null) throw new AgyError(`agy not runnable (${r.error})`);
  if (r.status !== 0) throw new AgyError(`agy exit ${r.status}`);
  return r.stdout;
}
