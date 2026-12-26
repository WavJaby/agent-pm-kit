import {
  agyPath
} from "./chunk-2KTG7C62.mjs";
import {
  cmdArgv
} from "./chunk-E4ME4FE5.mjs";
import {
  runBounded
} from "./chunk-GZP7XJ4N.mjs";
import {
  home,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/platform/antigravity-cli.ts
import fs from "node:fs";
import path from "node:path";
var ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
var AGY_TIMEOUT_S = 40;
var AgyError = class extends Error {
};
async function runAgy(argsOf, logName, boundS = AGY_TIMEOUT_S) {
  const agy = agyPath(), dir = path.join(stateRoot(), "cache", "antigravity");
  if (!agy) throw new AgyError("agy not found (tools.json, PATH, installer directory)");
  const argv = cmdArgv(agy, argsOf(path.join(dir, logName)));
  if (!argv) throw new AgyError("agy not runnable (a quote or % in a path)");
  fs.mkdirSync(dir, { recursive: true });
  const r = await runBounded(argv, { cwd: home(), timeoutMs: boundS * 1e3, env: { ...process.env, ...ENV }, windowsVerbatimArguments: argv[0] !== agy });
  if (r.timedOut) throw new AgyError(`agy did not finish within ${boundS} s`);
  if (r.error !== null) throw new AgyError(`agy not runnable (${r.error})`);
  if (r.status !== 0) throw new AgyError(`agy exit ${r.status}`);
  return r.stdout;
}

export {
  AGY_TIMEOUT_S,
  AgyError,
  runAgy
};
//# sourceMappingURL=chunk-HFWDTHDJ.mjs.map
