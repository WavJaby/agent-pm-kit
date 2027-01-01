import {
  classify
} from "./chunk-DXTSBKDS.mjs";
import {
  runBounded,
  runInWorker
} from "./chunk-GZP7XJ4N.mjs";
import {
  ACTIVE_SECS,
  PM,
  WORKER,
  callEvent,
  platformTools,
  renderHookOutput,
  role,
  sticky
} from "./chunk-2TJH4FP6.mjs";
import {
  PLATFORM_NAMES
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  CODE_KEY,
  DOCS_TABLE,
  KEYED_LINE,
  SOURCE_SUFFIXES,
  canonPath,
  docsPaths,
  findRoot,
  indexKey,
  keyPath,
  layoutOn,
  nodeRun,
  optInLines,
  projectRoot,
  projectStateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/skills/project-docs/hooks/notes-stop-core.ts
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
var TOOLS = join(PLUGIN_ROOT, "skills", "project-docs", "tools");
var NOTES_TOOL = join(TOOLS, "notes.mjs");
var GATE_TOOL = join(TOOLS, "git_hooks.mjs");
var DRIFT_CHECKS = ["dangling", "orphan", "uncovered", "paper-source", "duplicate-id", "stale-date", "generated-stale", "data-table", "module-size", "module-data", "kind"];
var DOT_DIRS_KEPT = /* @__PURE__ */ new Set([".agents"]);
var PRUNED = /* @__PURE__ */ new Set(["__pycache__", "docs"]);
function commonGitDir(root) {
  const dotgit = join(root, ".git");
  if (!existsSync(dotgit)) return null;
  if (statSync(dotgit).isDirectory()) return dotgit;
  const m = readFileSync(dotgit, "utf8").match(/^gitdir:\s*(.+)$/m);
  if (!m) throw new Error(`git cannot read the checkout ${root}: ${dotgit} is a file, not a gitdir pointer`);
  const gitdir = resolve(root, m[1].trim());
  const commondir = join(gitdir, "commondir");
  return existsSync(commondir) ? resolve(gitdir, readFileSync(commondir, "utf8").trim()) : gitdir;
}
function gateStatus(root) {
  const common = commonGitDir(root);
  if (!common) return null;
  let dir = join(common, "hooks");
  try {
    const cfg = readFileSync(join(common, "config"), "utf8");
    const m = cfg.match(/^\s*hooksPath\s*=\s*(.+)$/m);
    if (m) {
      const p = m[1].trim();
      dir = p.match(/^([A-Za-z]:)?[\\/]/) ? p : join(root, p);
    }
  } catch {
    return null;
  }
  let text = null;
  try {
    text = readFileSync(join(dir, "pre-commit"), "latin1");
  } catch {
  }
  return classify(text);
}
function gateMessage(root) {
  const s = gateStatus(root);
  if (s === null || s === "ok") return void 0;
  const why = s === "missing" ? "no pre-commit hook is installed" : s === "stale" ? "the project-docs gate in pre-commit is out of date" : "the pre-commit hook has no project-docs gate, so the gate may not run";
  return `project-docs: ${why}. An unextracted \`@@\` note may get committed. Install it: \`${nodeRun(GATE_TOOL, "--init")}\``;
}
var keptParts = (parts) => !parts.some((p) => PRUNED.has(p) || p.startsWith(".") && !DOT_DIRS_KEPT.has(p));
function walkFiles(root, dir, out) {
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (keptParts([e.name])) stack.push(p);
      } else {
        out.push(p.slice(root.length + 1).replaceAll("\\", "/"));
      }
    }
  }
}
var GIT_TIMEOUT_MS = 3e4;
function gitLs(root, args) {
  const done = spawnSync("git", ["-C", root, "-c", `safe.directory=${root}`, "ls-files", "-z", ...args], { encoding: "utf8", windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  if (done.status === 0) return done.stdout.split("\0").filter(Boolean);
  if (existsSync(join(root, ".git"))) throw new Error(`git cannot read the checkout ${root}: ${(done.stderr || done.error?.message || "").trim()}`);
  return null;
}
function codeFiles(root) {
  let rel = gitLs(root, ["--cached", "--others", "--exclude-standard"]);
  if (rel === null) {
    rel = [];
    walkFiles(root, root, rel);
  } else {
    for (const ignored of gitLs(root, ["--others", "--ignored", "--exclude-standard", "--directory"]) || []) {
      const dir = ignored.replace(/\/$/, "");
      if (ignored.endsWith("/") && dir.split("/").some((p) => DOT_DIRS_KEPT.has(p))) walkFiles(root, join(root, dir), rel);
    }
  }
  return rel.filter((p) => SOURCE_SUFFIXES.some((s) => p.endsWith(s)) && keptParts(p.split("/").slice(0, -1)));
}
function hasMarker(abs) {
  try {
    return readFileSync(abs, "utf8").includes("@@");
  } catch {
    return false;
  }
}
function markedFiles(root) {
  return codeFiles(root).filter((p) => hasMarker(join(root, p)));
}
var ALL_EDIT_TOOLS = new Set(PLATFORM_NAMES.flatMap((p) => platformTools(p).edit));
var ALL_EDIT_MARKERS = [...ALL_EDIT_TOOLS].map((t) => JSON.stringify(t));
function editRows(root, editTools, keep) {
  const rows = [];
  const log = docsPaths(root).hookLog;
  for (const name of [`${log}.1`, log]) {
    let text;
    try {
      text = readFileSync(name, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!keep(line)) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (editTools.has(row.tool)) rows.push(row);
    }
  }
  return rows;
}
function sessionEdits(root, sid, platform) {
  return new Set(
    editRows(root, new Set(platformTools(platform).edit), (l) => l.includes(sid)).filter((r) => r.session === sid).map((r) => r.file)
  );
}
function ownFiles(root, sid, platform) {
  const base = `${canonPath(root)}/`;
  return new Set(
    [...sid ? sessionEdits(root, sid, platform) : []].filter((f) => typeof f === "string").map(canonPath).filter((f) => f.startsWith(base)).map((f) => f.slice(base.length))
  );
}
var liveAt = (transcript, now) => {
  try {
    return now - statSync(transcript).mtimeMs < ACTIVE_SECS * 1e3;
  } catch {
    return false;
  }
};
function heldFiles(root, sid) {
  const base = `${canonPath(root)}/`;
  const latest = /* @__PURE__ */ new Map();
  for (const row of editRows(root, ALL_EDIT_TOOLS, (l) => ALL_EDIT_MARKERS.some((m) => l.includes(m)))) {
    const f = typeof row.file === "string" ? canonPath(row.file) : "";
    if (f.startsWith(base)) latest.set(f.slice(base.length), row);
  }
  const now = Date.now(), live = /* @__PURE__ */ new Map(), held = /* @__PURE__ */ new Set();
  for (const [rel, row] of latest) {
    if (!row.session || row.session === sid || !row.transcript) continue;
    if (!live.has(row.transcript)) live.set(row.transcript, liveAt(row.transcript, now));
    if (live.get(row.transcript)) held.add(rel);
  }
  return held;
}
function markedCodeFiles(root, sid, platform) {
  if (!sid) return [];
  const keys = /* @__PURE__ */ new Set();
  for (const file of sessionEdits(root, sid, platform)) {
    let m;
    try {
      m = indexKey(root, file);
    } catch (e) {
      hookError("notes-stop.code", e);
      continue;
    }
    if (typeof m === "object" && m.key.startsWith(CODE_KEY) && hasMarker(file)) keys.add(m.key);
  }
  return [...keys];
}
function worktreeMarked(root, cwd) {
  const none = { dir: null, keys: [] };
  try {
    const dir = cwd ? findRoot(cwd, [DOCS_TABLE.ROOT_MARKERS[1]]) : null;
    if (!dir || !statSync(join(dir, ".git")).isFile()) return none;
    const probe = indexKey(root, join(dir, "_.py"));
    if (typeof probe !== "object" || probe.checkout !== canonPath(dir) || probe.checkout === canonPath(root)) return none;
    if (probe.key.startsWith(CODE_KEY) && probe.checkout.startsWith("//")) return none;
    return {
      dir,
      keys: markedFiles(dir).map((rel) => indexKey(root, join(dir, rel))).filter((k) => typeof k === "object").map((k) => k.key)
    };
  } catch (e) {
    hookError("notes-stop.worktree", e);
    return none;
  }
}
function noteStats(root) {
  const { notes } = docsPaths(root);
  const rels = [];
  walkFiles(notes, notes, rels);
  return rels.filter((r) => r.endsWith(".note")).sort().map((r) => ({ rel: r, ...statSync(join(notes, r)) }));
}
function indexOutdated(root) {
  const stats = noteStats(root);
  if (!stats.length) return false;
  try {
    const index = statSync(docsPaths(root).notesIndex).mtimeMs;
    return stats.some((s) => s.mtimeMs > index);
  } catch {
    return true;
  }
}
function annotatedFilesMoved(root) {
  const p = docsPaths(root).notesHashes;
  if (!existsSync(p)) return false;
  const { files = {} } = JSON.parse(readFileSync(p, "utf8"));
  return Object.entries(files).some(([key, digest]) => {
    const abs = keyPath(root, key);
    if (abs === null || !existsSync(abs)) return true;
    return createHash("sha1").update(readFileSync(abs)).digest("hex").slice(0, 16) !== digest;
  });
}
function tell(message) {
  return { kind: "context", message };
}
function say(message) {
  return { kind: "notice", message };
}
async function notesStop(ev, { statePrefix = "", mode = "stop" } = {}) {
  const root = projectRoot(ev.cwd || process.cwd());
  if (!root) return void 0;
  const pm = pmSession(ev);
  if (mode === "prompt" && !pm) return void 0;
  let held, own;
  const ctx = {
    prefix: statePrefix,
    deadline: Date.now() + CHECKS_TIMEOUT_MS,
    prompt: mode === "prompt",
    worker: !pm,
    held: () => held ??= heldFiles(root, ev.sessionId),
    own: () => own ??= ownFiles(root, ev.sessionId, ev.platform)
  };
  if (mode === "prompt") {
    const parts = [notesPrompt(root, ev, ctx), await driftCheck(root, ev, ctx), await oneLineCheck(root, ctx)].filter(Boolean).map((o) => o.message);
    return parts.length ? tell(parts.join("\n\n")) : void 0;
  }
  const notes = await notesCheck(root, ev, ctx);
  if (pm || notes?.kind === "block") return notes;
  const notesMessage = notes;
  const drift = await driftCheck(root, ev, ctx);
  if (drift?.kind === "block") return notesMessage ? { kind: "block", reason: `${drift.reason}

${notesMessage.message}` } : drift;
  const base = notesMessage && drift ? say(`${notesMessage.message}

${drift.message}`) : notesMessage ?? drift;
  const nudge = await oneLineCheck(root, ctx);
  if (!nudge) return base;
  return base ? tell(`${nudge.message}

${base.message}`) : nudge;
}
function pendingMarkersMessage(root, ev) {
  const own = worktreeMarked(root, ev.cwd);
  const marked = [.../* @__PURE__ */ new Set([...markedFiles(root), ...own.keys, ...markedCodeFiles(root, ev.sessionId, ev.platform)])];
  if (!marked.length) return void 0;
  const shown = marked.slice(0, 3).join(", ");
  const worktree = own.keys.length ? ` In this worktree (${own.dir}): run it from there.` : marked.some((m) => m.startsWith(CODE_KEY)) ? " A code-root file in a worktree: `--checkout <worktree>`." : "";
  return `project-docs: ${marked.length} file(s) carry unextracted \`@@\` notes (${shown}${marked.length > 3 ? `, +${marked.length - 3}` : ""}). They are still readable in the source. Run \`${nodeRun(NOTES_TOOL, "extract --write")}\` at a stopping point -- before a commit or a compact.${worktree}`;
}
function notesPrompt(root, ev, ctx) {
  if (!layoutOn(root) || !existsSync(docsPaths(root).notes)) return void 0;
  const stamp = stampPath(root, ctx.prefix);
  const state = existsSync(stamp) ? readStamp(stamp) : {};
  const candidates = (Array.isArray(state.notices) ? state.notices : []).filter((s) => typeof s === "string" && s.length > 0);
  if (!candidates.length) return void 0;
  const sid = ev.sessionId || "_";
  const nextSeen = state.prompt?.session === sid ? [...state.prompt.seen] : [];
  const fresh = [];
  for (const text of candidates) {
    const id = createHash("sha1").update(text).digest("hex").slice(0, 16);
    if (!nextSeen.includes(id)) {
      nextSeen.push(id);
      fresh.push(text);
    }
  }
  if (fresh.length) writeFileSync(stamp, JSON.stringify({ ...state, prompt: { session: sid, seen: nextSeen } }));
  return fresh.length ? tell(fresh.join("\n\n")) : void 0;
}
async function notesCheck(root, ev, ctx) {
  if (!layoutOn(root) || !existsSync(docsPaths(root).notes)) return void 0;
  let openNotice;
  if (annotatedFilesMoved(root) || indexOutdated(root)) {
    const { out: report, failure } = await runCheck(root, ctx, { id: "stale", label: "notes.mjs stale", run: async (ms) => ran(await runInWorker("lib/project-docs/notes.ts", "staleReport", [root], ms)), inputs: () => staleInputs(root) });
    let staleOutcome;
    if (failure) {
      staleOutcome = blockOnce(root, failure, `project-docs: \`notes.mjs stale\` failed, so no note is being checked. Repair what it names.

${failure}`, ctx);
    } else if (/^(STALE|STRANDED|LOST)/m.test(report)) {
      staleOutcome = blockOnce(root, report, `project-docs: notes need attention.

${report}`, ctx);
    }
    if (staleOutcome) {
      if (staleOutcome.kind === "block" || ctx.worker) return staleOutcome;
      openNotice = staleOutcome.message;
    }
  }
  if (!ctx.worker) {
    const notices = [openNotice, pendingMarkersMessage(root, ev) ?? gateMessage(root)].filter((s) => typeof s === "string" && s.length > 0);
    const stamp = stampPath(root, ctx.prefix);
    const state = existsSync(stamp) ? readStamp(stamp) : {};
    if (notices.length) {
      writeFileSync(stamp, JSON.stringify({ ...state, notices }));
    } else if (state.notices !== void 0) {
      const { notices: _, ...rest } = state;
      writeFileSync(stamp, JSON.stringify(rest));
    }
    return void 0;
  }
  const msg = pendingMarkersMessage(root, ev);
  return msg ? say(msg) : void 0;
}
function staleInputs(root) {
  const dp = docsPaths(root);
  const sig = (p) => {
    try {
      const s = statSync(p);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  const read = (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return "";
    }
  };
  const hashes = read(dp.notesHashes);
  let annotated = [];
  try {
    annotated = Object.keys(JSON.parse(hashes).files ?? {});
  } catch {
  }
  const code = keyPath(root, CODE_KEY);
  const walked = code !== null && canonPath(code) !== canonPath(root) && !canonPath(code).startsWith("//") && existsSync(code) ? codeFiles(code) : [];
  return createHash("sha1").update(JSON.stringify([noteStats(root).map((s) => `${s.rel}:${s.size}:${s.mtimeMs}`), hashes, sig(dp.notesIndex), read(join(dp.docs, DOCS_TABLE.CODE_ROOT)), code !== null && existsSync(code), codeFiles(root), walked, annotated.map((key) => sig(keyPath(root, key) ?? ""))])).digest("hex");
}
var CHECKS_TIMEOUT_MS = 12e4;
function ran(r) {
  if (!r.ok) return { ok: false, why: r.failure, err: r.error.slice(0, 2e3), cause: r.error.split("\n", 1)[0] };
  if ("refused" in r.value) return { ok: false, why: "refused", err: r.value.refused, cause: r.value.refused };
  return { ok: true, out: r.value.report.trim() };
}
async function runCheck(root, ctx, { id, label, run, inputs }) {
  const stamp = stampPath(root, ctx.prefix);
  const state = readStamp(stamp);
  const last = state.failed?.[id];
  if (last && last.inputs === inputs()) return { out: "", failure: last.text, repeated: true };
  const r = await run(Math.max(0, ctx.deadline - Date.now()));
  if (r.ok) {
    if (last) writeFileSync(stamp, JSON.stringify({ ...state, failed: { ...state.failed, [id]: void 0 } }));
    return { out: r.out };
  }
  const text = `${label} failed (${r.why}): ${r.err}`;
  hookError(`notes-stop.${id}`, new Error(`${label} failed: ${r.cause}`));
  writeFileSync(stamp, JSON.stringify({ ...state, failed: { ...state.failed, [id]: { inputs: inputs(), text } } }));
  return { out: "", failure: text };
}
function docsFingerprint(root) {
  const parts = docsStats(root).map(({ p, sig }) => `${p}:${sig}`);
  if (!parts.length) return null;
  for (const p of instructionFiles(root)) parts.push(`${p}:${sigOf(p)}`);
  return createHash("sha1").update(parts.sort().join("\n")).digest("hex").slice(0, 16);
}
function instructionFiles(root) {
  const rules = join(root, ".agents", "rules");
  let names = [];
  try {
    names = readdirSync(rules).filter((n) => n.endsWith(".md"));
  } catch {
  }
  return [join(root, "CLAUDE.md"), join(root, "AGENTS.md"), join(root, ".agents", "AGENTS.md"), ...names.map((n) => join(rules, n))].filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile());
}
var PAPER_SOURCE_DIR = new RegExp(`^${DOCS_TABLE.PAPER_SOURCE.replace("/**", "").replaceAll(".", "\\.").replace("*", "[^/]+")}$`);
function docsStats(root) {
  const out = [];
  const { docs } = docsPaths(root);
  const stack = [docs];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith(".") && e.name !== DOCS_TABLE.PRIVATE) continue;
        if (!PAPER_SOURCE_DIR.test(p.slice(docs.length + 1).replaceAll("\\", "/"))) stack.push(p);
      } else if (e.name.endsWith(".md")) {
        const s = statSync(p);
        out.push({ p, sig: `${s.size}:${s.mtimeMs}` });
      }
    }
  }
  return out;
}
var driftKey = (f) => {
  const m = f.trim().match(/^(\S+?)(?::\d+)?:\s+(\S+)(.*)$/);
  if (!m) return f.trim();
  return [m[1], m[2].replace(/[`,]/g, ""), ...[...m[3].matchAll(/`([^`]*)`/g)].map((t) => t[1])].join(" | ");
};
function freshFindings(findings, baseline) {
  const count = (list) => list.reduce((m, f) => m.set(driftKey(f), (m.get(driftKey(f)) || 0) + 1), /* @__PURE__ */ new Map());
  const was = count(baseline), now = count(findings);
  return findings.filter((f) => now.get(driftKey(f)) > (was.get(driftKey(f)) || 0));
}
var pmSession = (ev) => role(ev) === PM;
async function driftCheck(root, ev, ctx) {
  if (!layoutOn(root)) return void 0;
  const fingerprint = docsFingerprint(root);
  if (!fingerprint) return void 0;
  const statePath = docsPaths(root, ctx.prefix).driftState;
  let state = { fingerprint: "", baseline: [] };
  try {
    if (existsSync(statePath)) state = JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
  }
  if (state.fingerprint === fingerprint) return void 0;
  const { out, failure, repeated } = await runCheck(root, ctx, { id: "drift", label: "docs_drift", run: async (ms) => ran(await runInWorker("lib/project-docs/drift.ts", "driftFindings", [root, DRIFT_CHECKS], ms)), inputs: () => fingerprint });
  if (failure) return repeated ? void 0 : (ctx.prompt ? tell : say)(`project-docs: the docs check failed, so no document is being checked. It runs again after the next document change.

${failure}`);
  const findings = out.split("\n").filter(Boolean);
  const checks = DRIFT_CHECKS.join(",");
  const seeding = !state.fingerprint || state.checks !== checks;
  const held = seeding ? /* @__PURE__ */ new Set() : ctx.held();
  const own = seeding || !ctx.worker ? void 0 : ctx.own();
  const isHeld = (f) => {
    const p = findingPath(f);
    if (p === void 0) return false;
    const names = [`docs/${p}`, p];
    return names.some((n2) => held.has(n2)) || own !== void 0 && !names.some((n2) => own.has(n2));
  };
  const old = state.baseline || [];
  const heldNow = findings.filter(isHeld), heldOld = old.filter(isHeld);
  const holding = freshFindings(heldNow, heldOld).length > 0 || freshFindings(heldOld, heldNow).length > 0;
  const open = findings.filter((f) => !isHeld(f));
  const fresh = seeding ? [] : freshFindings(
    open,
    old.filter((f) => !isHeld(f))
  );
  const areas = parseAreas(readFileSync(docsPaths(root).optIn, "utf8"));
  writeFileSync(statePath, JSON.stringify({ ...state, fingerprint: holding ? state.fingerprint : fingerprint, checks, baseline: [...open, ...heldOld] }));
  const me = ownerOf(ev.cwd ?? root);
  const theirs = fresh.filter((f) => {
    const o = areaOwner(areas, findingPath(f));
    return o && o !== me;
  });
  const mine = fresh.filter((f) => !theirs.includes(f));
  const warned = theirs.length ? (ctx.prompt ? tell : say)(`project-docs: ${theirs.length} new drift finding(s) in areas another session owns (docs/${DOCS_TABLE.OPT_IN}); not blocking, tell their owner.

${theirs.join("\n")}`) : void 0;
  if (!mine.length) return warned;
  const report = mine.join("\n");
  const n = mine.length;
  const text = `project-docs: docs_drift reports ${n} new finding(s) since the last document change.

${report}`;
  if (ctx.prompt) return tell(warned ? `${text}

${warned.message}` : text);
  return blockOnce(root, report, text, ctx);
}
var ONE_LINE_FM = /^one_line:[ \t]*(.*?)[ \t]*$/m;
var SECTION_HEAD = /^(#{2,3})[ \t]+(.+?)[ \t]*$/;
var FENCE_MD = /^ {0,3}(`{3,}|~{3,})/;
var PY_SYMBOL = /^(?:async[ \t]+def|def|class)[ \t]+([A-Za-z_]\w*)/gm;
var PY_DOC_OPEN = /^[rRuUbB]{0,2}("""|'''|"|')/;
var SHOWN = 5;
function mdShape(text) {
  const t = text.replace(/\r\n/g, "\n");
  const end = t.startsWith("---\n") ? t.indexOf("\n---", 3) : -1;
  const parts = [];
  let fence = null;
  for (const ln of t.split("\n")) {
    const f = FENCE_MD.exec(ln);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    const h = fence ? null : SECTION_HEAD.exec(ln);
    if (h) parts.push(`${h[1]} ${h[2]}`);
  }
  return { one: end > 0 ? ONE_LINE_FM.exec(t.slice(0, end))?.[1] ?? null : null, parts };
}
function pyShape(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || lines[i].startsWith("#"))) i++;
  const m = PY_DOC_OPEN.exec(lines[i] ?? "");
  let one = null;
  if (m) {
    const rest = lines[i].slice(m[0].length);
    const close = rest.indexOf(m[1]);
    one = (close >= 0 ? rest.slice(0, close) : rest).trim();
    if (!one && close < 0) one = (lines.slice(i + 1).find((l) => l.trim()) ?? "").split(m[1])[0].trim();
  }
  return { one, parts: [...text.matchAll(PY_SYMBOL)].map((x) => x[1]) };
}
async function gitList(root, args) {
  const done = await runBounded(["git", "-C", root, "-c", `safe.directory=${root}`, ...args, "-z"], { timeoutMs: GIT_TIMEOUT_MS });
  return done.status === 0 ? done.stdout.split("\0").filter(Boolean) : [];
}
async function headText(root, rel) {
  const done = await runBounded(["git", "-C", root, "-c", `safe.directory=${root}`, "show", `HEAD:${rel}`], { timeoutMs: GIT_TIMEOUT_MS });
  return done.status === 0 ? done.stdout : "";
}
var named = (xs) => xs.slice(0, SHOWN).join(", ") + (xs.length > SHOWN ? `, +${xs.length - SHOWN}` : "");
var sigOf = (abs) => {
  const s = statSync(abs);
  return `${s.size}:${s.mtimeMs}`;
};
async function oneLineCheck(root, ctx) {
  const dp = docsPaths(root, ctx.prefix);
  if (!layoutOn(root)) return void 0;
  let state = {};
  try {
    state = JSON.parse(readFileSync(dp.driftState, "utf8"));
  } catch {
  }
  const seeding = !state.oneLine || state.oneLineSkip !== DOCS_TABLE.PAPER_SOURCE;
  const old = state.oneLine ?? {};
  const held = seeding ? /* @__PURE__ */ new Set() : ctx.held();
  const now = {};
  const hits = [];
  const created = [];
  const relOf = (abs) => abs.slice(root.length + 1).replaceAll("\\", "/");
  for (const { p, sig } of docsStats(root)) {
    const rel = relOf(p);
    if (rel.split("/").includes("archive")) continue;
    const prev = old[rel];
    if (prev?.sig === sig || held.has(rel)) {
      if (prev) now[rel] = prev;
      continue;
    }
    let shape;
    try {
      shape = mdShape(readFileSync(p, "utf8"));
    } catch {
      continue;
    }
    now[rel] = { sig, ...shape };
    if (!prev) created.push(rel);
    else {
      const added = shape.parts.filter((h) => !prev.parts.includes(h));
      if (added.length) hits.push(`${rel}: new section(s) ${named(added)}`);
    }
  }
  const same = (a, b) => a.one === b.one && a.parts.join("\n") === b.parts.join("\n");
  const vanished = Object.entries(old).filter(([rel]) => rel.endsWith(".md") && !(rel in now)).map(([, v]) => v);
  for (const rel of created) if (!vanished.some((v) => same(v, now[rel]))) hits.push(`${rel}: created`);
  const changedPy = new Set((await Promise.all([gitList(root, ["diff", "--name-only", "HEAD"]), gitList(root, ["ls-files", "--others", "--exclude-standard"])])).flat());
  for (const rel of changedPy) {
    if (!rel.endsWith(".py") || !keptParts(rel.split("/").slice(0, -1))) continue;
    const abs = join(root, rel);
    let sig, text;
    try {
      sig = sigOf(abs);
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const prev = old[rel];
    if (prev?.sig === sig || held.has(rel)) {
      if (prev) now[rel] = prev;
      continue;
    }
    const shape = pyShape(text);
    now[rel] = { sig, ...shape };
    const before = prev ? prev.parts : pyShape(await headText(root, rel)).parts;
    const added = shape.parts.filter((s) => !before.includes(s));
    if (shape.one !== null && added.length) hits.push(`${rel}: new symbol(s) ${named(added)}`);
  }
  if (seeding || JSON.stringify(now) !== JSON.stringify(old)) writeFileSync(dp.driftState, JSON.stringify({ ...state, oneLine: now, oneLineSkip: DOCS_TABLE.PAPER_SOURCE }));
  if (seeding || !hits.length) return void 0;
  return tell(
    "project-docs: this turn changed what these files hold. Does each one's `one_line` (for code: the module docstring's first line) still state its whole content? Rewrite it, or split at a seam (skill project-docs). A reminder, nothing blocks; asked once per change.\n" + hits.map((h) => `- ${h}`).join("\n")
  );
}
var OWNER_LINE = /^owner:\s*(\S+)(?:\s+(.+?))?\s*$/i;
function parseAreas(text) {
  return optInLines(text).filter((l) => !KEYED_LINE.test(l)).map((l) => l.split(/\s+/)).filter((p) => p.length >= 2).map((p) => {
    const [area, owner] = p;
    return { area: area.replace(/^(\.\/)?(docs\/)?/, ""), owner };
  }).sort((a, b) => b.area.length - a.area.length);
}
var areaOwner = (areas, rel) => rel === void 0 ? void 0 : areas.find((a) => rel === a.area || rel.startsWith(a.area.endsWith("/") ? a.area : `${a.area}/`))?.owner;
var findingPath = (f) => f.trim().match(/^([^\s:`]+(?:\.\w+|\/)):/)?.[1]?.replace(/^docs\//, "");
function ownerOf(cwd) {
  try {
    const dir = resolve(cwd ?? "");
    const root = projectRoot(dir);
    if (!root) return void 0;
    const checkout = (d) => real(findRoot(d, [DOCS_TABLE.ROOT_MARKERS[1]]) ?? d);
    const mine = checkout(dir);
    for (const l of optInLines(readFileSync(docsPaths(root).optIn, "utf8"))) {
      const m = OWNER_LINE.exec(l);
      if (m && checkout(resolve(projectStateRoot(root), m[2] ?? ".")) === mine) return m[1];
    }
    return void 0;
  } catch {
    return void 0;
  }
}
var real = (p) => {
  try {
    return canonPath(realpathSync.native(p));
  } catch {
    return canonPath(p);
  }
};
function stampPath(root, prefix) {
  const dp = docsPaths(root);
  return join(existsSync(dp.notes) ? dp.notes : dp.privateDir, `.${prefix}notes-stop-state`);
}
function readStamp(stamp) {
  try {
    return JSON.parse(readFileSync(stamp, "utf8"));
  } catch {
    return {};
  }
}
function blockOnce(root, key, reason, ctx) {
  const stamp = stampPath(root, ctx.prefix);
  const state = readStamp(stamp);
  const blocked = state.blocked ?? [];
  const id = createHash("sha1").update(key).digest("hex").slice(0, 16);
  if (blocked.includes(id)) {
    return say(`project-docs: ${key.split(/\r?\n/)[0]} (blocked once already; still open)`);
  }
  const { notices: _, ...rest } = state;
  writeFileSync(stamp, JSON.stringify({ ...rest, blocked: [...blocked, id] }));
  return { kind: "block", reason };
}
var codeFilesJson = (root) => JSON.stringify(codeFiles(resolve(root)));
async function main(call) {
  try {
    const mode = call.args[0] === "prompt" ? "prompt" : "stop";
    const ev = callEvent(call);
    const outcome = await notesStop(ev, { mode });
    if (!outcome) return "";
    const noted = (text) => sticky("notes-stop", pmSession(ev) ? PM : WORKER, text);
    return renderHookOutput(call.platform, outcome.kind === "block" ? { kind: "block", reason: noted(outcome.reason) } : outcome.kind === "notice" ? outcome : { kind: "context", event: mode === "prompt" ? "UserPromptSubmit" : "Stop", text: noted(outcome.message) });
  } catch (e) {
    hookError("notes-stop", e);
    return "";
  }
}

export {
  heldFiles,
  notesStop,
  driftKey,
  freshFindings,
  mdShape,
  pyShape,
  parseAreas,
  areaOwner,
  ownerOf,
  codeFilesJson,
  main
};
//# sourceMappingURL=chunk-OMWO45ER.mjs.map
