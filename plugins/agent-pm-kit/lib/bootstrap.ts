// SPDX-License-Identifier: MIT
// SessionStart hook: points the stable launcher at this plugin version. Writes <state>/root (this plugin root) and <state>/launch.mjs (copy of lib/launch.mjs), each only when its bytes differ.
// Also: one setup nudge per shipped rule set (rules_sha) that differs from the one setup last recorded (a text-only change instead starts `setup.mjs sync`, syncRules), and one per installed Antigravity / Codex record whose rules_sha or Codex override is stale.
// Own rules: one nudge per set of sections in the person's own instruction files that setup.json own_rules holds no answer for (ownRulesNudge).
// Update notice: <state>/plugin-version holds the version the last PM session start saw; the Action needed items of the versions after it go to the PM once (CHANGELOG.md of this plugin root).
// Notices: each is built under its own guard and marked as delivered only after it was emitted; one that throws costs that one only, and it comes back next start.
// Personal store (lib/personal.ts): a PM session start runs `personal.mjs sync` detached when an entry is newer than INDEX.md; silent otherwise.
// Project memory (lib/memory.ts): a PM session start in a project with docs/.agent tells once per project when a platform memory is on or the project's Claude store holds files.
// Root = PLUGIN_ROOT, not CLAUDE_PLUGIN_ROOT: same value inside Claude, and tests need no env. Several config dirs on different versions: last session start wins.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { actionSince } from "./changelog.ts";
import { startDetached } from "./detach-core.ts";
import { hookError } from "./hook-errors.ts";
import { writeFileAtomic } from "./lockfile.ts";
import { memoryNotice } from "./memory.ts";
import { ownSections } from "./own-rules.ts";
import { DOCS_TABLE, NAME, findRoot, layoutOn, mainCheckout, projectRoot, projectStateRoot, stateRoot, t3AntigravityInstances } from "./paths.ts";
import { syncIfStale } from "./personal.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { t3Thread } from "./context-usage.ts";
import { codexStale, rulesChanged, rulesSha, setUnchanged, staleCopies } from "./rules.ts";
import { skillsDue } from "./skill-links.ts";
import { callEvent } from "./platform/index.ts";
import type { HookCall, HookResult, HookEvent } from "./platform/types.ts";
import { PM, contextOutput, replyIsRead, role, sticky } from "./sticky.ts";
import { SPARSE_FILE, SPARSE_MEMBER, privateRepos } from "./worktree-set.ts";

type Notice = { text: string; mark?: () => void };

/** Replace file when content differs; temp + rename so a job starting the launcher never reads half a file. */
function sync(file: string, bytes: Buffer): void {
  try {
    if (fs.readFileSync(file).equals(bytes)) return;
  } catch {}
  writeFileAtomic(file, bytes);
}

const readJson = (f: string): any => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
};

// A notice = {text ("" = nothing to say), mark?: records it as delivered, run only after the emit}, or null.

/** Setup nudge, null when the rules this plugin ships are the ones setup last recorded, or were already nudged about. <state>/setup-nudged = their rules_sha. */
function nudge(state: string, root: string): Notice | null {
  const version = readJson(path.join(root, ".claude-plugin", "plugin.json")).version ?? "";
  const done = readJson(path.join(state, "setup.json"));
  if (!rulesChanged(root, done)) return null;
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const mark = path.join(state, "setup-nudged");
  let last = "";
  try {
    last = fs.readFileSync(mark, "utf8").trim();
  } catch {}
  if (last === shipped) return null;
  // rules "declined" = the manager reviewed them and chose not to import (setup skip): nudge again only because they changed, and say so
  const what = !done.rules_sha
    ? "agent-pm-kit is installed but its setup has not run."
    : done.rules === "declined"
      ? `The rules shipped by agent-pm-kit (version ${version}) changed since the Manager reviewed and declined them.`
      : `The rules shipped by agent-pm-kit (version ${version}) changed since setup last recorded them.`;
  const text = `${what} Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to review the rules against their CLAUDE.md and link the chosen ones into the config dir's rules/ (it backs up CLAUDE.md and settings.json first and cuts from CLAUDE.md only sections they choose to move${done.rules_sha ? "; recorded answers are kept, only what is new is asked" : ""}). Do not run setup yourself.`;
  return { text, mark: () => sync(mark, Buffer.from(shipped, "utf8")) };
}

/** Installed rule copies follow this plugin root without a setup rerun: starts `setup.mjs sync` detached when a copy differs from root's file, a Codex override's inputs changed (the one generated
 *  copy; the other platforms load by reference), a recorded Codex skill link does not reach root (skill-links.ts), or the set is unchanged and an import record still holds an older rules_sha (a text-only manifest change). Copies, not links: an unprivileged Windows file symlink fails (WinError 1314 / EPERM), a hard link breaks on replace.
 *  Detached (no hook waits on it): this session may load the old texts, the next one the new. A failing sync lands in hook-errors.log via the launcher. -> started. */
function syncRules(state: string, root: string): boolean {
  const done = readJson(path.join(state, "setup.json"));
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const imports = [done.choice === "import" ? done.rules_sha : shipped, ...Object.keys(PLATFORM_NAME).map((p) => (done.platforms?.[p]?.choice === "import" ? done.platforms[p].rules_sha : shipped))];
  const codex = Array.isArray(done.installed) && (codexStale(state, done).sync.length > 0 || skillsDue(root, done.platforms?.codex)); // setup.mjs sync does nothing without "installed"
  if (!codex && !staleCopies(root, state, done).length && !(setUnchanged(root, done) && imports.some((s) => s !== shipped))) return false;
  startDetached(process.execPath, [path.join(root, "tools", "setup.mjs"), "sync"]);
  return true;
}

const PLATFORM_NAME: Record<string, string> = { antigravity: "Antigravity", codex: "Codex", grok: "Grok" };

/** T3 Code instances without an enabled agent-pm-kit key in config/hooks.json. */
function t3HooksLacking(instances: readonly { id: string; dir: string }[]): string[] {
  return instances
    .filter(({ dir }) => {
      const own = readJson(path.join(dir, "config", "hooks.json"))?.[NAME];
      return !(own && typeof own === "object" && !Array.isArray(own) && own.enabled !== false);
    })
    .map(({ id }) => id);
}

/** text once per basis: mark holds the digest of the last one told. basis "" = nothing to say, and the mark goes, so the same basis later is told again. */
function oncePer(mark: string, basis: string, text: string): Notice {
  const digest = basis ? createHash("sha256").update(basis).digest("hex") : "";
  let last = "";
  try {
    last = fs.readFileSync(mark, "utf8").trim();
  } catch {}
  return { text: digest && last !== digest ? text : "", mark: () => (digest ? sync(mark, Buffer.from(digest, "utf8")) : fs.rmSync(mark, { force: true })) };
}

/** Platform rules or hooks stale: each installed platform (setup.json platforms.<p>, choice import) whose rules_sha is not the shipped one, each Codex home whose override inputs changed but that sync cannot regenerate (codexStale blocked), and each T3 Antigravity instance lacking the hooks key. Marked by the digest of the details: a re-apply (no detail) removes the mark, so a later change nudges again. */
function platformNudge(state: string, root: string): Notice | null {
  const done = readJson(path.join(state, "setup.json"));
  const shipped = rulesSha(root, Array.isArray(done.modules) ? done.modules : []);
  const details = new Set<string>();
  for (const [p, name] of Object.entries(PLATFORM_NAME)) {
    const rec = done.platforms?.[p];
    if (rec?.choice !== "import") continue;
    if (rec.rules_sha !== shipped && !setUnchanged(root, done)) details.add(`${name}: rules written from an earlier rule set`); // texts only: syncRules applies them
    if (p === "codex" && codexStale(state, done).blocked.length) details.add(`${name}: AGENTS.override.md is missing or not setup's, and its inputs changed`);
  }
  const agyHooks = done.platforms?.["antigravity-hooks"];
  if (agyHooks && typeof agyHooks === "object" && Object.keys(agyHooks).length) {
    for (const id of t3HooksLacking(t3AntigravityInstances())) details.add(`Antigravity: T3 Code instance ${id.slice(0, 8)} does not have the agent-pm-kit hooks`);
  }
  const list = [...details].join("; ");
  return oncePer(path.join(state, "platform-nudged"), list, `The rules agent-pm-kit installed for Codex or Antigravity are stale: ${list}. Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` to refresh them (recorded answers are kept). Do not run setup yourself.`);
}

/** Sections of the person's own instruction files, on every platform, that are new or changed since their last answer (setup.json own_rules). Never answered: once for all sections together, whatever changes later. Before setup ran its own nudge covers this step. */
function ownRulesNudge(state: string): Notice | null {
  const done = readJson(path.join(state, "setup.json"));
  if (!done.rules_sha) return null;
  const open = ownSections().filter((s) => s.state !== "answered"),
    files = [...new Set(open.map((s) => s.target.paths[0]))].join(", ");
  const basis = !open.length ? "" : done.own_rules ? open.map((s) => `${s.key} ${s.sha}`).join("\n") : "never answered";
  return oncePer(
    path.join(state, "own-rules-nudged"),
    basis,
    `Own rules: ${open.length} section(s) of the Manager's own instruction files new or changed since their last answer (${files}). Tell the Manager once, in this turn's closing message: run \`/agent-pm-kit:setup\` (own rules step; recorded answers are kept). Do not run setup yourself.`,
  );
}

/** Action needed items since the version recorded at the last PM session start. mark records the installed version, items or not; nothing recorded (first install) -> no text. */
function updateNotice(state: string, root: string): Notice | null {
  const installed = readJson(path.join(root, ".claude-plugin", "plugin.json")).version;
  if (!installed) return null;
  const mark = path.join(state, "plugin-version");
  let recorded = "";
  try {
    recorded = fs.readFileSync(mark, "utf8").trim();
  } catch {}
  // No record but setup ran: an install from before this record existed (<= 0.1.5); setup.json's version is the last one it knew. Fresh install: neither -> silent.
  if (!recorded) recorded = readJson(path.join(state, "setup.json")).version ?? "";
  if (recorded === installed) return null;
  let items: string[] = [];
  if (recorded) {
    try {
      items = actionSince(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), recorded, installed);
    } catch {} // no CHANGELOG in this copy: nothing to relay
  }
  const text = items.length ? `agent-pm-kit is now ${installed} (was ${recorded}). Action needed for the Manager:\n${items.map((i) => `- ${i}`).join("\n")}\nRelay each item to the Manager once, in this turn's closing message. Do not act on them yourself.` : "";
  return {
    text,
    mark: () => {
      if (recorded) sync(path.join(state, "plugin-version.prev"), Buffer.from(`${JSON.stringify({ version: recorded, updated_at: new Date().toISOString() })}\n`, "utf8"));
      sync(mark, Buffer.from(installed + "\n", "utf8"));
    },
  };
}

/** Memory notice for cwd's project when its docs layout is on (layoutOn; dispatch-only has no fact home in docs/.agent), else null. */
function memory(state: string, cwd: string | null, root: string): Notice | null {
  const project = cwd ? projectRoot(path.resolve(cwd)) : null;
  return project !== null && layoutOn(project) ? memoryNotice(state, projectStateRoot(project), root) : null;
}

const isDirectory = (p: string): boolean => fs.existsSync(p) && fs.statSync(p).isDirectory();
const hasPaperSources = (papers: string): boolean => isDirectory(papers) && fs.readdirSync(papers).some((name) => isDirectory(path.join(papers, name, "source")));

/** docs/.agent with paper sources and no t3.json: T3 would copy the e-prints into every worktree; the PM commits both files before registering. */
function sparseNotice(corpus: string): string | null {
  if (fs.existsSync(path.join(corpus, "t3.json")) || !hasPaperSources(path.join(corpus, "papers"))) return null;
  const json = JSON.stringify({ worktreeSparsePatternsPath: SPARSE_FILE });
  return `docs/${DOCS_TABLE.PRIVATE} has paper sources and no t3.json: commit both files in docs/${DOCS_TABLE.PRIVATE} before registering it: t3.json = ${json}, and ${SPARSE_FILE} with the lines ${SPARSE_MEMBER.join(" and ")} (add other large data folders workers do not need). Otherwise T3 copies the paper sources into every worktree.`;
}

/** Only the PM can read T3 project settings. Give it the absolute paths expected in trackedFolders. */
function t3Registration(cwd: string | null): Notice | null {
  if (!cwd || !t3Thread()) return null;
  const checkout = findRoot(cwd, [".git"]);
  if (!checkout) return null;
  const main = mainCheckout(checkout);
  const paths = privateRepos(main).map((repo) => path.join(main, repo));
  if (!paths.length) return null;
  const lines = [
    `T3 worktree registration. Compare \`t3_project_read\` \`trackedFolders\` paths with these private repos of the main checkout: ${JSON.stringify(paths)}`,
    "If every path is registered, continue. If any are missing, ask the Manager to switch this PM thread to Full access for one turn. In that turn call `t3_project_update` with the existing `trackedFolders` plus the missing repos (the field replaces the list), then ask the Manager to switch back to Auto.",
  ];
  const sparse = sparseNotice(path.join(main, "docs", DOCS_TABLE.PRIVATE));
  if (sparse) lines.push(sparse);
  return { text: lines.join("\n") };
}

const guarded = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch (e) {
    hookError("bootstrap", e);
    return null;
  }
};

export function main(call: HookCall): HookResult {
  try {
    const root = PLUGIN_ROOT;
    const state = stateRoot();
    fs.mkdirSync(state, { recursive: true });
    sync(path.join(state, "launch.mjs"), fs.readFileSync(path.join(root, "lib", "launch.mjs")));
    sync(path.join(state, "root"), Buffer.from(root, "utf8"));
    let p: HookEvent | undefined;
    try {
      p = callEvent(call);
    } catch {}
    // Only a SessionStart payload spends the notices: a script or `schedule.mjs install` (empty stdin) would use them up unseen.
    // PM sessions a person reads only: a worker would swallow them too, and would record the version before the PM saw it.
    // One additionalContext per run: the notices are joined, so stdout stays one JSON object.
    // Every role: a T3-delegated worker loads the installed rules too. Before the notices: nudge and platformNudge stay silent on what this sync settles.
    if (p?.event !== "SessionStart") return "";
    const { cwd } = p;
    const pm = replyIsRead(call.platform) && role(p) === PM;
    guarded(() => syncRules(state, root));
    if (pm) {
      const setupNudges = [() => nudge(state, root), () => platformNudge(state, root), () => ownRulesNudge(state)];
      const notices = [() => updateNotice(state, root), () => memory(state, cwd, root), ...setupNudges, () => t3Registration(cwd)].map(guarded).filter((n): n is Notice => Boolean(n));
      const texts = notices.filter((n) => n.text).map((n) => sticky("bootstrap", PM, n.text));
      guarded(() => syncIfStale(state, root)); // detached; a stale index loads one session late at most
      return {
        out: texts.length ? contextOutput(p, texts.join("\n\n")) : "",
        delivered: () => {
          for (const n of notices) if (n.mark) guarded(n.mark);
        },
      };
    }
  } catch (e) {
    hookError("bootstrap", e); // Windows: rename over a file another process holds open fails; the next session retries
  }
  return "";
}
