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
  } catch {
    /* host refuses: the run is as good at normal priority */
  }
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  Object.assign(process.env, { GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "maintenance.auto", [`GIT_CONFIG_VALUE_${n}`]: "false" });
}

/** PID of the run that took the turn, for the runs it starts. Compared with the lock's owner: a value left over in some environment frees nobody from waiting. */
const HOLDER = "AGENT_PM_KIT_TEST_RUN";
export const turnLock = (): string => path.join(stateRoot(), "test-run.lock");

/** members: PID -> start time, "" = not read yet. */
type Turn = { owner: number; checkout: string; members: Map<number, string> };
/** Lock text: owner PID, checkout, then `<pid>` or `<pid> <start time>` per process of the run, appended as they start; the last line of a PID counts. */
function readTurn(lock: string): Turn | null {
  let lines: string[];
  try {
    lines = fs.readFileSync(lock, "utf8").split("\n");
  } catch {
    return null; // free, or just being removed
  }
  const [owner, checkout = "", ...rest] = lines;
  const members = new Map([[Number(owner), ""]]);
  for (const line of rest.filter(Boolean)) {
    const [pid, ...start] = line.split(" ");
    members.set(Number(pid), start.join(" "));
  }
  return Number(owner) > 0 ? { owner: Number(owner), checkout, members } : null; // 0: created, not written yet
}

/** Windows reuses PIDs at once: a dead member's PID may name a process that never ends. Asked once per member: one that dies later is seen as dead by the next poll. */
const same = new Map<string, boolean>();
function lives(pid: number, start: string): boolean {
  if (!alive(pid)) return false;
  const key = `${pid} ${start}`;
  if (start && !same.has(key)) {
    const now = processStart(pid);
    same.set(key, now === null || now === start);
  }
  return same.get(key) ?? true;
}
const living = (turn: Turn): number | undefined => [...turn.members].find(([pid, start]) => lives(pid, start))?.[0];

/** Adds a process to the turn this run is part of; nothing in a run without one. The turn stays taken while any member lives: killing a runner leaves its suites running, and the next run must not start beside them. */
export function joinTurn(pid: number): void {
  const lock = turnLock();
  if (!process.env[HOLDER] || readTurn(lock)?.owner !== Number(process.env[HOLDER])) return;
  fs.appendFileSync(lock, `${pid}\n`); // at once; reading the start time takes about a second on Windows
  const start = processStart(pid);
  if (start) fs.appendFileSync(lock, `${pid} ${start}\n`);
}

/** Waits, without limit, until no other whole test run of this OS user is on the machine; the turn is then taken until this process and every joined one end, killed included.
 *  A run started by the holder joins its turn at once. One line names the run waited for. */
export function takeTurn(checkout: string, say: (line: string) => void = console.log): void {
  const lock = turnLock();
  if (process.env[HOLDER] && readTurn(lock)?.owner === Number(process.env[HOLDER])) return joinTurn(process.pid);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const note = `${path.resolve(checkout)}\n${process.pid} ${processStart(process.pid) ?? ""}\n`;
  const taken = (): boolean => {
    const turn = readTurn(lock);
    return !turn || living(turn) !== undefined;
  }; // unreadable = released meanwhile: the next poll decides
  let named = 0;
  do {
    // bounded acquires, not one endless: a lock file this user may not touch then throws
    const turn = readTurn(lock),
      pid = turn && living(turn);
    if (!turn || !pid || turn.owner === named) continue;
    named = turn.owner;
    say(`waiting for the test run of pid ${pid} in ${turn.checkout} (${lock})`);
  } while (!acquire(lock, LOCK_WAIT_MS, taken, note));
  process.env[HOLDER] = String(process.pid);
  process.on("exit", () => {
    const turn = readTurn(lock);
    if (turn?.owner !== process.pid) return;
    turn.members.delete(process.pid);
    if (living(turn) === undefined) release(lock);
  });
}
