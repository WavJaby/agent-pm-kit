// SPDX-License-Identifier: MIT
// PM-state hook for a project whose docs/.agent/HANDOFF.md has a `## Now` section. `session-start` (SessionStart, matcher compact) re-injects `## Now` (cut at NOW_CAP) and `context_usage.py --state`;
// `pre-compact` (PreCompact) adds the guidance text to the compaction summary.
// Scope: PM session (sticky.mjs role) whose cwd, or an ancestor up to the repo root (.git), holds docs/.agent/HANDOFF.md with `## Now`; otherwise silent.
// HANDOFF is read as text and never executed: no command named by a project file runs. Never blocks a compaction. Failure policy: any error -> exit 0, logged (lib/hook-errors.mjs).
// Usage: node handoff-state.mjs session-start|pre-compact < hook-payload.json
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PM, addContext, isDirectRun, readPayload, role, sticky } from "./sticky.mjs";
import { effective } from "../lib/config.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { DOCS_TABLE, docsPaths, isPrivateRepo } from "../lib/paths.mjs";
import { runTool } from "../lib/run-tool.mjs";

const SCRIPTS = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/", import.meta.url));
const HANDOFF_FILE = `docs/${DOCS_TABLE.HANDOFF}`; // as the PM reads it, in every message this hook writes
const NOW = /^## Now\b/m;
const NOW_CAP = 9_000; // hook output cap is 10,000 characters per hook; context_usage adds a few lines
const TOOL_TIMEOUT_MS = 20_000;
// PreCompact stdout becomes summary instructions; docs cap it at 10,000 characters per hook.
const GUIDANCE =
  "PM: pending work, held branches, Manager questions and running workers live in " + HANDOFF_FILE + " `## Now` and in `context_usage.py --state`, re-injected after this compaction by the SessionStart hook. " +
  "The summary carries the current conversation thread only (what the Manager asked last, in their words; what is half-done in this turn; anything said since the last `Now` write); `Now`'s `Next:` line already names the step to resume. Do not copy worker lists, land queues, quota or disk state into it.";

if (isDirectRun(import.meta.url)) {
  try {
    handle(process.argv[2], readPayload());
  } catch (e) {
    hookError("handoff-state", e);
  }
}

function handle(mode, p) {
  if (mode !== "session-start" && mode !== "pre-compact") throw new Error(`unknown mode ${mode}`);
  const h = role(p) === PM ? findHandoff(p.cwd) : undefined;
  if (!h) return;
  if (mode === "session-start") sessionStart(p, h);
  else process.stdout.write(sticky("handoff-state", PM, GUIDANCE));
}

/** {root, text} of the nearest docs/.agent/HANDOFF.md with a `## Now` heading, from cwd up to the repo root; no repo above cwd -> cwd only. */
export function findHandoff(cwd) {
  for (const dir of ancestors(resolve(cwd ?? ""))) {
    const file = docsPaths(dir).handoff;
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    if (NOW.test(text)) return { root: dir, text };
  }
  return undefined;
}

/** cwd, then its parents, ending at the first directory that holds .git (the repo root). A docs/.agent candidate is skipped: its .git is the private corpus's. */
function ancestors(cwd) {
  const out = [];
  for (let d = cwd; ; d = dirname(d)) {
    if (!isPrivateRepo(d)) {
      out.push(d);
      if (existsSync(join(d, ".git"))) return out;
    }
    if (dirname(d) === d) return [cwd];
  }
}

/** The `## Now` section, cut at NOW_CAP characters; the cut names the file that holds the rest. */
export function nowSection(text) {
  const s = rawNow(text);
  return s.length > NOW_CAP ? `${s.slice(0, NOW_CAP)}\n[cut at ${NOW_CAP} characters; the rest is in ${HANDOFF_FILE}]` : s;
}

/** The whole `## Now` section, up to the next H2. */
function rawNow(text) {
  const a = text.search(NOW);
  const b = text.indexOf("\n## ", a + 1);
  return text.slice(a, b < 0 ? undefined : b).trimEnd();
}

/** Warning line (with trailing blank line) when `## Now` exceeds maxKb KB of UTF-8; "" otherwise. Measured before the NOW_CAP cut, so the cut never hides the overflow. */
export function sizeWarning(text, maxKb) {
  const kb = Buffer.byteLength(rawNow(text), "utf8") / 1024;
  if (!(kb > maxKb)) return "";
  return `WARNING: ${HANDOFF_FILE} \`## Now\` is ${kb.toFixed(1)} KB, limit ${maxKb} KB (handoff.now_max_kb): it is a state snapshot, not a log. Move finished and old entries to memory/ or the archive now; past ${NOW_CAP} characters the re-injection below drops them.\n\n`;
}

function sessionStart(p, h) {
  const ctx =
    "Post-compaction state for the PM. The summary is not a state carrier; this is. " +
    "Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt.\n\n" +
    `${sizeWarning(h.text, effective("delegation-orchestrator")["handoff.now_max_kb"])}${HANDOFF_FILE}\n${nowSection(h.text)}\n\n$ context_usage.py --state\n${contextUsage(h.root, p)}`;
  addContext("SessionStart", sticky("handoff-state", PM, ctx));
}

/** Session half of the PM state from the delegation-orchestrator tool; fails open, the reason is the text. */
function contextUsage(root, p) {
  const args = ["--state", "--cwd", root];
  if (/^[0-9a-f-]{36}$/.test(p.session_id ?? "")) args.push("--session", p.session_id);
  const r = runTool(join(SCRIPTS, "context_usage.py"), args, { encoding: "utf8", timeout: TOOL_TIMEOUT_MS, windowsHide: true });
  if (r.error) return `context_usage not run: ${r.error.code ?? r.error.message}`;
  if (r.status !== 0) return `context_usage failed (rc=${r.status}): ${(r.stderr ?? "").trim().split("\n").pop()}`;
  return r.stdout.trim();
}
