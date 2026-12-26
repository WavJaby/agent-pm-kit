import {
  renameRetry,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  PM,
  blockOutput,
  callEvent,
  contextOutput,
  role,
  sticky
} from "./chunk-G4PVGOS6.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/config-links.ts
import { createHash } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
var FIX = () => `node "${join(stateRoot(), "launch.mjs")}" config-links relink`;
var manifestFile = () => join(stateRoot(), "config-links.json");
var stateFile = () => join(stateRoot(), "config-links.state");
var sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
var sameFile = (a, b) => {
  const x = statSync(a, { bigint: true }), y = statSync(b, { bigint: true });
  return x.dev === y.dev && x.ino === y.ino;
};
function linkKind(p, target) {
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
function removeLink(p) {
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}
function replaceWithLink(a, b) {
  const tmp = `${b}.tmp-${process.pid}`;
  linkSync(a, tmp);
  renameRetry(tmp, b);
}
function check(m, state, { create = false } = {}) {
  const problems = [], repaired = [];
  const fail = (b, e) => problems.push(`${b}: ${e.code ?? e.message}`);
  for (const mirror of m.mirrors) {
    for (const name of m.hardlinks) {
      const a = join(m.primary, name), b = join(mirror, name);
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
        } catch (e) {
          fail(b, e);
        }
        continue;
      }
      if (sameFile(a, b)) {
        state.good[b] = sha(a);
        continue;
      }
      const ha = sha(a), hb = sha(b), g = state.good[b];
      if (ha === hb || g && (hb === g || ha === g)) {
        if (ha !== hb && ha === g) writeFileSync(a, readFileSync(b));
        try {
          replaceWithLink(a, b);
        } catch (e) {
          fail(b, e);
          continue;
        }
        state.good[b] = sha(a);
        repaired.push(`${b} re-linked (${ha === hb ? "same contents" : ha === g ? "mirror edit kept" : "primary edit kept"})`);
        continue;
      }
      const newer = statSync(b).mtimeMs > statSync(a).mtimeMs ? b : a;
      problems.push(`hard link broken: ${b} is no longer the same file as ${a} (${g ? "both sides changed since the last good check" : "no stored hash"}; newer = ${newer}). Fix: copy the newer file over the other, then relink`);
    }
    for (const name of m.junctions) {
      const a = join(m.primary, name), b = join(mirror, name);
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
        symlinkSync(a, b, "junction");
        repaired.push(`${b} junction made`);
      } catch (e) {
        fail(b, e);
      }
    }
  }
  return { problems, repaired };
}
function loadManifest() {
  try {
    return JSON.parse(readFileSync(manifestFile(), "utf8"));
  } catch {
    return void 0;
  }
}
function loadState() {
  const empty = { good: {}, reported: "", repaired: [] };
  try {
    return { ...empty, ...JSON.parse(readFileSync(stateFile(), "utf8")) };
  } catch {
    return empty;
  }
}
function saveState(state) {
  mkdirSync(stateRoot(), { recursive: true });
  writeFileAtomic(stateFile(), JSON.stringify(state, null, 1));
}
function hook(mode, ev) {
  const m = loadManifest();
  if (!m) return "";
  const state = loadState();
  const { problems, repaired } = check(m, state);
  if (repaired.length) state.repaired = [...state.repaired, ...repaired.map((r) => `${(/* @__PURE__ */ new Date()).toISOString()} ${r}`)].slice(-20);
  const sig = problems.join("\n");
  const isPM = role(ev) === PM;
  const block = isPM && mode === "stop" && problems.length > 0 && !ev.stopActive && sig !== state.reported;
  state.reported = problems.length ? block ? sig : state.reported : "";
  saveState(state);
  if (!problems.length || !isPM) return "";
  const msg = `Config-dir link check (hooks/config-links.mjs) found ${problems.length} problem(s) between the Claude config dirs that it left unrepaired; each line says why. Tell the Manager what broke and the exact steps to reconnect it (keep the newer contents; \`${FIX()}\` makes missing links and junctions):
- ` + problems.join("\n- ");
  if (mode === "session-start") return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("config-links", PM, msg));
  return block ? blockOutput(ev, sticky("config-links", PM, msg)) : "";
}
function relink() {
  const m = loadManifest();
  if (!m) throw new Error(`no manifest at ${manifestFile()}`);
  const state = loadState();
  const { problems, repaired } = check(m, state, { create: true });
  saveState(state);
  return { fixed: repaired, not_fixed: problems };
}
function relinkCommand() {
  try {
    const { fixed, not_fixed } = relink();
    for (const r of fixed) process.stdout.write(`fixed: ${r}
`);
    for (const p of not_fixed) process.stderr.write(`not fixed: ${p}
`);
    process.exitCode = not_fixed.length ? 1 : 0;
  } catch (e) {
    process.stderr.write(`config-links: ${e?.message ?? e}
`);
    process.exitCode = 1;
  }
}
function main(call) {
  const mode = call.args[0];
  try {
    if (mode === "session-start" || mode === "stop") return hook(mode, callEvent(call));
    throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError("config-links", e);
    return "";
  }
}

export {
  sameFile,
  check,
  relink,
  relinkCommand,
  main
};
//# sourceMappingURL=chunk-XGK4ZYR2.mjs.map
