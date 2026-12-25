// What keeps test runs from filling the host they share with a person and with other checkouts: priority, no background Git work, one whole run at a time.
// Users: ci_local.ts, test_plugin.mjs, build_plugin.ts --test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquire, alive, LOCK_WAIT_MS, processStart, release } from "../plugins/agent-pm-kit/lib/lockfile.ts";
import { stateRoot } from "../plugins/agent-pm-kit/lib/paths.ts";

/** Below-normal priority + `maintenance.auto=false` for this process and all it starts (both inherited): interactive work goes first, and a fixture's commit starts no `git maintenance`. */
export function limitLoad(setPriority: (priority: number) => void = os.setPriority): void {
  const low = os.constants.priority.PRIORITY_BELOW_NORMAL;
  try {
    if (os.getPriority() < low) setPriority(low);
  } catch { /* host refuses: the run is as good at normal priority */ }
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  Object.assign(process.env, { GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "maintenance.auto", [`GIT_CONFIG_VALUE_${n}`]: "false" });
}

/** PID of the run holding the turn, for the runs it starts. Compared with the lock's owner: a value left over in some environment frees nobody from waiting. */
const HOLDER = "AGENT_PM_KIT_TEST_RUN";
export const turnLock = (): string => path.join(stateRoot(), "test-run.lock");

type Holder = { text: string; pid: number; started: string; checkout: string };
/** Lock text = PID, start time, checkout, one per line. */
function readHolder(lock: string): Holder | null {
  try {
    const text = fs.readFileSync(lock, "utf8");
    const [pid, started = "", checkout = ""] = text.split("\n");
    return { text, pid: Number(pid), started, checkout };
  } catch {
    return null; // free, or just being removed: acquire decides
  }
}

/** Waits, without limit, until no other whole test run of this OS user is on the machine; holds the turn until this process ends, killed included.
 *  Returns at once in a run started by the holder. One line per holder waited for. */
export function takeTurn(checkout: string, say: (line: string) => void = console.log): void {
  const lock = turnLock();
  if (process.env[HOLDER] && readHolder(lock)?.pid === Number(process.env[HOLDER])) return;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const note = `${processStart(process.pid) ?? ""}\n${path.resolve(checkout)}`;
  let seen = "", reused = 0;
  do { // bounded acquires, not one endless: a lock file this user may not touch then throws
    const h = readHolder(lock);
    if (!h || h.text === seen || !alive(h.pid)) continue;
    seen = h.text;
    // Windows reuses PIDs at once: a killed holder's PID may name a process that never ends. Asked once per holder: a holder that dies during the wait is seen by the next poll.
    const now = h.started ? processStart(h.pid) : null;
    reused = now && now !== h.started ? h.pid : 0;
    if (!reused) say(`waiting for the test run of pid ${h.pid} in ${h.checkout} (${lock})`);
  } while (!acquire(lock, LOCK_WAIT_MS, (pid) => pid !== reused && alive(pid), note));
  process.env[HOLDER] = String(process.pid);
  process.on("exit", () => { if (readHolder(lock)?.pid === process.pid) release(lock); });
}
