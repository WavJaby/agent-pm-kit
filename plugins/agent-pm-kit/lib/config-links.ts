// SPDX-License-Identifier: MIT
// Checks that the config dirs of a second account still share files with the primary: hard links by file id, junctions by target.
// Why: an editor or the CLI that saves by write-temp-then-rename replaces a hard link with a private copy, silently forking settings/CLAUDE.md per account.
// Auto-repair when unambiguous: each good check stores the shared file's sha256 (state.good); after a break, the side still equal to it is stale -> the edited side's bytes win and the link is re-created (primary keeps its file id).
// Both sides changed, or no stored hash yet -> nothing touched, reported instead. So are missing links and junction faults: only relink makes those.
// Manifest <state>/config-links.json {primary, mirrors[], hardlinks[], junctions[]}; absent -> silent (the plugin ships none: the links are personal). State <state>/config-links.state.
// Usage: node hooks/config-links.mjs session-start|stop < hook-payload.json
//        node hooks/config-links.mjs relink   (manual, no stdin): also makes missing links and junctions; refuses what it cannot make safe; exit 1 while anything is left
// session-start: while broken, every session start gets the report as additionalContext.
// stop: blocks the stop once per new breakage (state.reported) so the PM sees the reason and tells the Manager; stop_hook_active or an already-reported signature -> silent.
// PM sessions only speak (a Worker cannot reach the Manager); check + repair run in every session. Never fails the session; an error is logged (lib/hook-errors.ts).
import { createHash } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PM, contextOutput, blockOutput, role, sticky } from "./sticky.ts";
import { callEvent } from "./platform/index.ts";
import { hookError } from "./hook-errors.ts";
import { renameRetry, writeFileAtomic } from "./lockfile.ts";
import { stateRoot } from "./paths.ts";
import type { HookCall, HookEvent } from "./platform/types.ts";

type Manifest = { primary: string; mirrors: string[]; hardlinks: string[]; junctions: string[] };
type State = { good: Record<string, string>; reported: string; repaired: string[] };

// fix text names the stable launcher, not this versioned path: old plugin roots are deleted on update
const FIX = () => `node "${join(stateRoot(), "launch.mjs")}" config-links relink`;
const manifestFile = () => join(stateRoot(), "config-links.json");
const stateFile = () => join(stateRoot(), "config-links.state");
const sha = (p: string): string => createHash("sha256").update(readFileSync(p)).digest("hex");
// dev + ino, not the path: a junction and its target are the same directory with two names
export const sameFile = (a: string, b: string): boolean => {
  const x = statSync(a, { bigint: true }),
    y = statSync(b, { bigint: true });
  return x.dev === y.dev && x.ino === y.ino;
};

/** "ok" | "link" (a link to elsewhere, or dangling) | "real" (a file or directory of its own) | "missing". */
function linkKind(p: string, target: string): "ok" | "link" | "real" | "missing" {
  try {
    if (!lstatSync(p).isSymbolicLink()) return "real";
  } catch {
    return "missing";
  }
  try {
    return sameFile(p, target) ? "ok" : "link";
  } catch {
    return "link";
  }
}

/** Removes the link itself, never its target. Windows junctions refuse unlink; rmdir removes them. */
function removeLink(p: string): void {
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}

/** Hard link made at a temp name, then renamed over b: b is never missing. A failure before the rename leaves the old b in place; the caller reports it. */
function replaceWithLink(a: string, b: string): void {
  const tmp = `${b}.tmp-${process.pid}`;
  linkSync(a, tmp);
  renameRetry(tmp, b);
}

/** {problems, repaired}. create: also make missing hard links and junctions (relink). Unsafe cases are problems, never touched. */
export function check(m: Manifest, state: State, { create = false }: { create?: boolean } = {}): { problems: string[]; repaired: string[] } {
  const problems: string[] = [],
    repaired: string[] = [];
  const fail = (b: string, e: any) => problems.push(`${b}: ${e.code ?? e.message}`);
  for (const mirror of m.mirrors) {
    for (const name of m.hardlinks) {
      const a = join(m.primary, name),
        b = join(mirror, name);
      if (!existsSync(a)) {
        problems.push(`${a} missing (primary copy)`);
        continue;
      }
      if (!existsSync(b)) {
        if (!create) {
          problems.push(`${b} missing: fix = ${FIX()}`);
          continue;
        }
        try {
          linkSync(a, b);
          state.good[b] = sha(a);
          repaired.push(`${b} linked`);
        } catch (e: any) {
          fail(b, e);
        }
        continue;
      }
      if (sameFile(a, b)) {
        state.good[b] = sha(a);
        continue;
      }
      const ha = sha(a),
        hb = sha(b),
        g = state.good[b];
      if (ha === hb || (g && (hb === g || ha === g))) {
        if (ha !== hb && ha === g) writeFileSync(a, readFileSync(b)); // mirror was edited: in-place write keeps the primary's file id
        try {
          replaceWithLink(a, b);
        } catch (e: any) {
          fail(b, e);
          continue;
        } // not unlink-first: a failed link must not leave b missing
        state.good[b] = sha(a);
        repaired.push(`${b} re-linked (${ha === hb ? "same contents" : ha === g ? "mirror edit kept" : "primary edit kept"})`);
        continue;
      }
      const newer = statSync(b).mtimeMs > statSync(a).mtimeMs ? b : a;
      problems.push(`hard link broken: ${b} is no longer the same file as ${a} (${g ? "both sides changed since the last good check" : "no stored hash"}; newer = ${newer}). Fix: copy the newer file over the other, then relink`);
    }
    for (const name of m.junctions) {
      const a = join(m.primary, name),
        b = join(mirror, name);
      const kind = linkKind(b, a);
      if (kind === "ok") continue;
      if (kind === "real") {
        problems.push(`${b} is a real directory, not a junction: check first whether it holds files the primary lacks; then move it aside and relink`);
        continue;
      }
      if (!create) {
        problems.push(`junction ${kind}: ${b} should point at ${a}: fix = ${FIX()}`);
        continue;
      }
      if (!existsSync(a)) {
        problems.push(`${a} missing (primary copy)`);
        continue;
      }
      try {
        if (kind === "link") removeLink(b);
        symlinkSync(a, b, "junction"); // type is ignored off Windows: a plain symlink there
        repaired.push(`${b} junction made`);
      } catch (e: any) {
        fail(b, e);
      }
    }
  }
  return { problems, repaired };
}

function loadManifest(): Manifest | undefined {
  try {
    return JSON.parse(readFileSync(manifestFile(), "utf8"));
  } catch {
    return undefined;
  }
}

function loadState(): State {
  const empty = { good: {}, reported: "", repaired: [] };
  try {
    return { ...empty, ...JSON.parse(readFileSync(stateFile(), "utf8")) };
  } catch {
    return empty;
  }
}

function saveState(state: State): void {
  mkdirSync(stateRoot(), { recursive: true });
  writeFileAtomic(stateFile(), JSON.stringify(state, null, 1)); // read by every session at SessionStart and Stop: a torn read loses the `good` hashes
}

/** Hook entry: check + repair in every session; a PM session gets the report (SessionStart context, or a Stop block once per breakage). */
function hook(mode: "session-start" | "stop", ev: HookEvent): string {
  const m = loadManifest();
  if (!m) return "";
  const state = loadState();
  const { problems, repaired } = check(m, state);
  if (repaired.length) state.repaired = [...state.repaired, ...repaired.map((r) => `${new Date().toISOString()} ${r}`)].slice(-20);
  const sig = problems.join("\n");
  const isPM = role(ev) === PM;
  const block = isPM && mode === "stop" && problems.length > 0 && !ev.stopActive && sig !== state.reported;
  state.reported = problems.length ? (block ? sig : state.reported) : "";
  saveState(state);
  if (!problems.length || !isPM) return "";
  const msg =
    `Config-dir link check (hooks/config-links.mjs) found ${problems.length} problem(s) between the Claude config dirs that it left unrepaired; each line says why. Tell the Manager what broke and the exact steps to reconnect it (keep the newer contents; \`${FIX()}\` makes missing links and junctions):\n- ` +
    problems.join("\n- ");
  if (mode === "session-start") return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("config-links", PM, msg));
  return block ? blockOutput(ev, sticky("config-links", PM, msg)) : "";
}

/** Makes every link check() can make safe; the rest is `not_fixed`. */
export function relink(): { fixed: string[]; not_fixed: string[] } {
  const m = loadManifest();
  if (!m) throw new Error(`no manifest at ${manifestFile()}`);
  const state = loadState();
  const { problems, repaired } = check(m, state, { create: true });
  saveState(state);
  return { fixed: repaired, not_fixed: problems };
}
/** Manual repair, no stdin; exit 1 while anything is left. The user reads the error here. */
export function relinkCommand(): void {
  try {
    const { fixed, not_fixed } = relink();
    for (const r of fixed) process.stdout.write(`fixed: ${r}\n`);
    for (const p of not_fixed) process.stderr.write(`not fixed: ${p}\n`);
    process.exitCode = not_fixed.length ? 1 : 0;
  } catch (e: any) {
    process.stderr.write(`config-links: ${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}

/** Hook handler: args[0] = session-start | stop. */
export function main(call: HookCall): string {
  const mode = call.args[0];
  try {
    if (mode === "session-start" || mode === "stop") return hook(mode, callEvent(call));
    throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError("config-links", e);
    return "";
  }
}
