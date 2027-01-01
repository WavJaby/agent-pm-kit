import {
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  BINDS_DIR,
  coreRules,
  rulesSha,
  setUnchanged
} from "./chunk-U7LJWD5X.mjs";
import {
  counted,
  manifestOf
} from "./chunk-O2P4C7YV.mjs";
import {
  readJson
} from "./chunk-5U2VHOV4.mjs";
import {
  candidates
} from "./chunk-JTHPENGS.mjs";
import {
  locked,
  renameRetry,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  NAME,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/setup-files.ts
import fs from "node:fs";
import path from "node:path";
var Refusal = class extends Error {
};
var NT = process.platform === "win32";
var fold = (p) => NT ? p.toLowerCase() : p;
var code = (e) => e.code;
var message = (e) => e instanceof Error ? e.message : String(e);
var byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var keyOf = (p) => fold(path.resolve(p));
var canon = (p) => fold(real(path.resolve(p)));
function real(p) {
  const s = lstat(p);
  if (s?.isFile() && s.nlink > 1) return path.join(real(path.dirname(p)), path.basename(p));
  try {
    return fs.realpathSync.native(p);
  } catch (e) {
    if (code(e) !== "ENOENT" && code(e) !== "ENOTDIR") return p;
  }
  if (isLink(p)) return real(path.resolve(path.dirname(p), fs.readlinkSync(p)));
  const up = path.dirname(p);
  return up === p ? p : path.join(real(up), path.basename(p));
}
var lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};
var stat = (p) => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};
var present = (p) => lstat(p) !== null;
var isFile = (p) => stat(p)?.isFile() ?? false;
var isDir = (p) => stat(p)?.isDirectory() ?? false;
var isLink = (p) => lstat(p)?.isSymbolicLink() ?? false;
function removeLink(p) {
  try {
    fs.unlinkSync(p);
  } catch {
    fs.rmdirSync(p);
  }
}
function linkTarget(p) {
  return isLink(p) ? keyOf(path.resolve(path.dirname(p), fs.readlinkSync(p).replace(/^\\\\\?\\/, ""))) : null;
}
function reaches(p, target) {
  const t = linkTarget(p);
  return t !== null && (t === keyOf(target) || fs.existsSync(p) && fs.existsSync(target) && canon(p) === canon(target));
}
function linkDirs(links, verify) {
  const done = [], made = [];
  const make = (to, p) => fs.symlinkSync(to, p, "junction");
  const undo = () => {
    for (const { p, target, was } of done) {
      if (reaches(p, target)) removeLink(p);
      if (was !== null && !present(p)) make(was, p);
    }
    for (const d of made) if (isDir(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
  };
  try {
    for (const [p, target] of links) {
      const was = linkTarget(p);
      for (let d = path.dirname(p); !isDir(d); d = path.dirname(d)) made.push(d);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      done.push({ p, target, was });
      if (was !== null) removeLink(p);
      make(target, p);
    }
    verify?.();
  } catch (e) {
    undo();
    throw e;
  }
  return undo;
}
function mdFiles(dir, { deep = false } = {}) {
  const seen = /* @__PURE__ */ new Set(), out = [];
  const walk = (d) => {
    if (!isDir(d) || seen.has(canon(d))) return;
    seen.add(canon(d));
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n);
      if (n.startsWith(".")) continue;
      if (deep && isDir(f)) walk(f);
      else if (n.endsWith(".md")) out.push(f);
    }
  };
  walk(dir);
  return out.sort(byText);
}
function readBytes(p) {
  try {
    return fs.readFileSync(p);
  } catch (e) {
    if (code(e) === "ENOENT" || code(e) === "ENOTDIR") return null;
    throw e;
  }
}
var readText = (p) => new TextDecoder("utf-8", { fatal: true }).decode(readBytes(p) ?? Buffer.alloc(0)).replaceAll("\r\n", "\n");
var same = (a, b) => a === null || b === null ? a === b : a.equals(b);
function writeIfChanged(p, data) {
  const want = Buffer.from(data);
  if (same(readBytes(p), want)) return false;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if ((stat(p)?.nlink ?? 0) > 1) {
    const fd = fs.openSync(p, "r+");
    try {
      fs.writeSync(fd, want, 0, want.length, 0);
      fs.ftruncateSync(fd, want.length);
    } finally {
      fs.closeSync(fd);
    }
  } else writeFileAtomic(isLink(p) && isFile(p) ? fs.realpathSync.native(p) : p, want);
  return true;
}
function each(actions) {
  const done = {}, errors = [];
  for (const [p, act] of actions)
    try {
      done[p] = act();
    } catch (e) {
      errors.push(`${p}: ${message(e)}`);
    }
  if (errors.length) throw new Error(errors.join("; "));
  return done;
}
var failing = /* @__PURE__ */ new Set();
var failWrite = (p) => {
  failing.add(canon(p));
};
function allOrNothing(files, body) {
  const prev = files.map((p) => [p, readBytes(p)]), made = [];
  for (const p of files) for (let d = path.dirname(p); !isDir(d) && !made.includes(d); d = path.dirname(d)) made.push(d);
  try {
    return body();
  } catch (e) {
    const back = (p, was) => () => {
      if (was !== null) writeIfChanged(p, was);
      else if (present(p)) fs.unlinkSync(p);
    };
    try {
      each([
        ...prev.toSorted((a, b) => Number(a[1] === null) - Number(b[1] === null)).map(([p, was]) => [p, back(p, was)]),
        // originals first: a kill in between loses no text
        ...made.toSorted((a, b) => b.length - a.length).map(
          (d) => [
            d,
            () => {
              if (isDir(d) && !fs.readdirSync(d).length) fs.rmdirSync(d);
            }
          ]
        )
      ]);
    } catch (r) {
      throw new Error(`${message(e)}; rollback incomplete: ${message(r)}`);
    }
    throw e;
  }
}
function writeSet(plan) {
  return allOrNothing(
    plan.map(([p]) => p),
    () => {
      const changed = [];
      for (const [p, data] of plan) {
        if (failing.has(canon(p))) throw new Error(`${p}: --fail-write`);
        if (data !== null) {
          if (writeIfChanged(p, data)) changed.push(p);
        } else if (present(p)) {
          fs.unlinkSync(p);
          changed.push(p);
        }
      }
      const bad = plan.filter(([p, data]) => !same(readBytes(p), data === null ? null : Buffer.from(data))).map(([p]) => p);
      if (bad.length) throw new Error(`verify failed: ${bad.join(", ")}`);
      return changed;
    }
  );
}
function backupDir() {
  const t = /* @__PURE__ */ new Date(), two = (n) => String(n).padStart(2, "0");
  const stamp = path.join(stateRoot(), "backup", `${t.getFullYear()}${two(t.getMonth() + 1)}${two(t.getDate())}-${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}`);
  let dir = stamp;
  for (let n = 2; fs.existsSync(dir); n++) dir = `${stamp}-${n}`;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
var copy = (src, dst) => {
  fs.copyFileSync(src, dst);
  const s = fs.statSync(src);
  fs.utimesSync(dst, s.atime, s.mtime);
};
function putBack(from, p) {
  if (same(readBytes(p), fs.readFileSync(from))) return;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  copy(from, tmp);
  renameRetry(tmp, p);
}
var saveManifest = (dir, m) => {
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m, null, 1));
  return dir;
};
function backupConfig(cfg, names) {
  const dir = backupDir(), files = {};
  for (const n of names) if (files[n] = readBytes(path.join(cfg, n)) !== null) copy(path.join(cfg, n), path.join(dir, n));
  return saveManifest(dir, { config_dir: path.resolve(cfg), files });
}
function backupFiles(files) {
  const dir = backupDir();
  return saveManifest(dir, {
    kind: "files",
    files: files.map((p, k) => {
      const row = { path: path.resolve(p), existed: readBytes(p) !== null };
      if (!row.existed) return row;
      const saved = `f${k}-${path.basename(p)}`;
      copy(p, path.join(dir, saved));
      return { ...row, saved };
    })
  });
}
var readManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
function restore(dir, m) {
  const rows = m.kind === "files" ? m.files.map((f) => ({ name: f.path, to: f.path, from: path.join(dir, f.saved ?? ""), existed: f.existed })) : Object.entries(m.files).map(([n, existed]) => ({ name: n, to: path.join(m.config_dir, n), from: path.join(dir, n), existed }));
  return each(
    rows.toSorted((a, b) => Number(b.existed) - Number(a.existed)).map(
      ({ name, to, from, existed }) => [
        name,
        () => {
          if (!existed) {
            if (!present(to)) return "absent";
            fs.unlinkSync(to);
            return "removed";
          }
          if (m.kind === "files" && (stat(to)?.nlink ?? 0) > 1)
            writeIfChanged(to, fs.readFileSync(from));
          else putBack(from, to);
          return "restored";
        }
      ]
    )
  );
}
var recordFile = () => path.join(stateRoot(), "setup.json");
var record = () => readJson(recordFile());
var save = (file, doc) => {
  writeSet([[file, `${JSON.stringify(doc, null, 1)}
`]]);
};
function withLock(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return locked(`${file}.lock`, body);
}
function updateState(name, change) {
  const file = path.join(stateRoot(), name);
  withLock(file, () => save(file, change(readJson(file))));
}
var writeRecord = (rec) => save(recordFile(), rec);
var withRecordLock = (body) => withLock(recordFile(), body);
var updateRecord = (change) => updateState("setup.json", change);
function spans(lines) {
  const out = [];
  let title = "", head = null, start = 0, fence = "";
  lines.forEach((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) fence = mark[1];
    else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = "";
    const m = fence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) return;
    out.push({ title, head, start, end: i });
    [title, head, start] = [m[1], i, i + 1];
  });
  return [...out, { title, head, start, end: lines.length }];
}
function sections(text) {
  const lines = text.split("\n");
  return spans(lines).map(({ title, start, end }) => ({ title, body: lines.slice(start, end) })).filter(({ title, body }) => title || body.some((l) => l.trim()));
}
function cutLines(file, cuts) {
  const raw = readBytes(file).toString("utf8"), bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = raw.slice(bom.length).split(/(?<=\n)/), kept = lines.filter((_, i) => !cuts.some((c) => i >= c.start && i < c.end));
  if (cuts.some((c) => c.end >= lines.length) && !kept.at(-1)?.trim()) kept.pop();
  return Buffer.from(bom + kept.join(""));
}
var norm = (line) => line.trim().replace(/\s+/g, " ").replace(/^(?:[-*+]|\d+\.)\s+/, "").toLowerCase();
var normLines = (lines) => lines.map(norm).filter(Boolean);

// plugins/agent-pm-kit/lib/setup-rules.ts
import { spawnSync } from "node:child_process";
import fs2 from "node:fs";
import path2 from "node:path";
var modDir = path2.join(PLUGIN_ROOT, "rules");
var useModules = (dir) => {
  modDir = path2.resolve(dir);
};
var quote = (s) => `'${s}'`;
var FIELDS = { question: isText, example: isText, binds: isText, settings_keys: Array.isArray };
var OPTIONAL = { group: isText, default: (v) => typeof v === "boolean", label: isText };
function isText(v) {
  return typeof v === "string";
}
var moduleFile = (name) => path2.join(modDir, "modules", `${name}.md`);
var coreNames = () => coreRules(PLUGIN_ROOT).map(([n]) => n);
var moduleName = (name, m) => `${BINDS_DIR[m[name].binds]}/${name}`;
function entryProblem(name, e, core) {
  const isObject = e !== null && typeof e === "object" && !Array.isArray(e);
  const bad = [...Object.keys(FIELDS).filter((k) => !isObject || !FIELDS[k](e[k])), ...Object.keys(OPTIONAL).filter((k) => isObject && Object.hasOwn(e, k) && !OPTIONAL[k](e[k]))];
  if (bad.length) return `fields ${bad.join(", ")} missing or of the wrong type`;
  if (!Object.hasOwn(BINDS_DIR, e.binds)) return `binds ${quote(e.binds)} not one of pm, workers, all`;
  if (e.default !== void 0 && e.group === void 0) return "default without group";
  if (e.group !== void 0 && !e.group.trim()) return "group name empty";
  if (core.has(`${BINDS_DIR[e.binds]}/${name}`)) return "a core rule of its audience dir has this name";
  return isFile(moduleFile(name)) ? null : `no ${moduleFile(name)}`;
}
function groupProblem(names, m) {
  if (new Set(names.map((n) => m[n].question)).size > 1) return "members with different questions";
  const bare = names.filter((n) => !m[n].label), defaults = names.filter((n) => m[n].default === true).length;
  if (bare.length) return `members without a label: ${bare.join(", ")}`;
  return defaults === 1 ? null : `${defaults} members with default true, needs exactly one`;
}
function manifest() {
  const file = path2.join(modDir, "modules.json"), stop = (why) => {
    throw new Refusal(`${file}: ${why}`);
  };
  let m;
  try {
    m = manifestOf(PLUGIN_ROOT, modDir);
  } catch (e) {
    return stop(message(e));
  }
  if (m === null || typeof m !== "object" || Array.isArray(m)) stop("not an object");
  const core = new Set(coreNames());
  for (const [name, e] of Object.entries(m)) {
    const why = entryProblem(name, e, core);
    if (why) stop(`module ${quote(name)}: ${why}`);
  }
  for (const g of new Set(
    Object.values(m).map((e) => e.group).filter((g2) => g2 !== void 0)
  )) {
    const why = groupProblem(
      Object.keys(m).filter((n) => m[n].group === g),
      m
    );
    if (why) stop(`group ${quote(g)}: ${why}`);
  }
  return m;
}
function pickModules(names) {
  const m = manifest(), unknown = names.filter((n) => !Object.hasOwn(m, n)), groups = /* @__PURE__ */ new Map();
  if (unknown.length) throw new Refusal(`unknown module(s): ${unknown.join(", ")}; known: ${Object.keys(m).join(", ") || "none"}`);
  return Object.keys(m).filter((n) => names.includes(n)).map((n) => {
    const g = m[n].group;
    if (groups.has(g)) throw new Refusal(`group ${quote(g)}: two members chosen (${groups.get(g)}, ${n}); pick one`);
    if (g !== void 0) groups.set(g, n);
    return n;
  });
}
var newModules = () => Object.keys(manifest()).filter((n) => !list(record().offered).includes(n));
function recordedModules() {
  const m = manifest(), rec = record();
  return Object.keys(m).filter((n) => counted(n, m, rec));
}
var versionAndSha = (mods) => ({ version: readJson(path2.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).version, rules_sha: rulesSha(PLUGIN_ROOT, mods, modDir) });
var installedDir = () => path2.join(stateRoot(), "rules");
var installedPath = (rule) => `${path2.join(installedDir(), ...rule.split("/"))}.md`;
function sourceFile(rule) {
  const core = `${path2.join(PLUGIN_ROOT, "rules", ...rule.split("/"))}.md`;
  return isFile(core) ? core : moduleFile(rule.split("/").at(-1));
}
function installedNames(mods) {
  const m = manifest();
  return [...coreNames(), ...mods.map((n) => moduleName(n, m))];
}
var list = (v) => Array.isArray(v) ? v : [];
var isTheirs = (rule, installed, keep) => !keep.includes(rule) && !installed.includes(rule) && isFile(installedPath(rule)) && !readBytes(installedPath(rule)).equals(readBytes(sourceFile(rule)) ?? Buffer.alloc(0));
var VALID_INSTALLED = /^(?:shared|pm|worker)\/[^/]+$/;
function copyRules(mods, keep) {
  const want = installedNames(mods);
  updateRecord((rec) => {
    const prev = list(rec.installed), theirs = want.filter((r) => isTheirs(r, prev, keep));
    if (theirs.length) throw new Refusal(`${theirs.join(", ")} in ${installedDir()} is your own file under a plugin rule name: rename it, or keep it (apply --keep), then rerun`);
    for (const r of want) if (!keep.includes(r) || !isFile(installedPath(r))) writeIfChanged(installedPath(r), fs2.readFileSync(sourceFile(r)));
    for (const r of prev) if (typeof r === "string" && VALID_INSTALLED.test(r) && !want.includes(r) && isFile(installedPath(r))) fs2.unlinkSync(installedPath(r));
    return { ...rec, installed: want };
  });
}
function pickKeep(names, mods) {
  const known = installedNames(mods), given = names?.map((n) => n.replace(/\.md$/, "")) ?? list(record().keep);
  const unknown = names === null ? [] : given.filter((n) => !known.includes(n));
  if (unknown.length) throw new Refusal(`--keep: not in the installed rule set: ${unknown.join(", ")}; installed: ${known.join(", ")}`);
  return known.filter((n) => given.includes(n));
}
var saveKeep = (keep) => updateRecord(({ keep: _, ...rec }) => ({ ...rec, ...keep.length ? { keep } : {} }));
var kitStems = () => installedNames(Object.keys(manifest())).map((n) => n.split("/").at(-1));
var stems = (rules) => rules.filter((n) => n.startsWith("shared/")).map((n) => n.slice("shared/".length));
function ownShared() {
  const kit = stems(installedNames(Object.keys(manifest())));
  return mdFiles(path2.join(installedDir(), "shared")).map((f) => path2.basename(f, ".md")).filter((s) => !kit.includes(s));
}
var sharedDelivered = (mods) => [.../* @__PURE__ */ new Set([...stems(installedNames(mods)), ...ownShared()])].sort(byText);
function allSources() {
  const m = manifest();
  return [...coreRules(PLUGIN_ROOT).map(([rule, file]) => ({ rule, file, module: false })), ...Object.keys(m).map((n) => ({ rule: moduleName(n, m), file: moduleFile(n), module: true }))];
}
function kitSections(file, { every = false } = {}) {
  const byTitle = /* @__PURE__ */ new Map();
  for (const { rule, file: f } of allSources()) for (const { title, body } of sections(readText(f))) byTitle.set(norm(title), [...byTitle.get(norm(title)) ?? [], { rule, lines: new Set(normLines(body)) }]);
  const lines = readText(file).split("\n");
  return spans(lines).flatMap(({ title, head, start, end }) => {
    const parts = byTitle.get(norm(title));
    if (head === null || !parts) return [];
    const mine = normLines(lines.slice(start, end)), hits = parts.map((p) => mine.filter((l) => p.lines.has(l)).length);
    const found = mine.filter((l) => parts.some((p) => p.lines.has(l))).length, match = 2 * found >= mine.length ? "same" : "differs";
    return every || match === "same" ? [{ section: title, rule: parts[hits.indexOf(Math.max(...hits))].rule, match, found, total: mine.length, start: head, end }] : [];
  });
}
function compare(cfg) {
  const own = readText(path2.join(cfg, "CLAUDE.md")), ownRaw = own.split("\n"), ownLines = new Set(normLines(ownRaw));
  const bodies = new Map(
    sections(own).filter((s) => s.title).map((s) => [norm(s.title), s.body.join("\n").trim()])
  );
  const names = installedNames(recordedModules()), rec = record(), installed = list(rec.installed), keep = list(rec.keep);
  const linked = rulesLinked(cfg);
  const imported = /* @__PURE__ */ new Set([...linkedRules(cfg, "rules").map((n) => `shared/${n}`), ...linked ? names.filter((n) => !n.startsWith("shared/")) : []]);
  const rows = allSources().flatMap(
    ({ rule, file, module }) => sections(readText(file)).flatMap(({ title, body }) => {
      const lines = normLines(body), found = lines.filter((l) => ownLines.has(l)).length, theirs = bodies.get(norm(title));
      if (!lines.length) return [];
      const row = { rule, section: title, found, total: lines.length, ...module ? { module } : {}, ...names.includes(rule) && keep.includes(rule) && isFile(installedPath(rule)) ? { kept: true } : {} };
      if (imported.has(rule)) return [{ ...row, status: "imported" }];
      if (found === lines.length) return [{ ...row, status: "same" }];
      if (theirs === void 0 && !found) return [{ ...row, status: "new" }];
      return [{ ...row, status: "differs", rule_text: body.join("\n").trim(), user_text: theirs ?? ownRaw.filter((l) => lines.includes(norm(l))).join("\n") }];
    })
  );
  for (const f of mdFiles(installedDir(), { deep: true })) {
    const rule = path2.relative(installedDir(), f).slice(0, -3).replaceAll(path2.sep, "/");
    if (!installed.includes(rule) && !names.includes(rule)) rows.push({ rule, status: "foreign", path: f });
  }
  return [...rows, ...names.filter((n) => isTheirs(n, installed, keep)).map((n) => ({ rule: n, status: "shadowed", path: installedPath(n) }))];
}
var personalStore = () => path2.join(stateRoot(), "personal");
var personalIndex = () => path2.join(personalStore(), "index", "INDEX.md");
var INDEX_HEAD = "<!-- generated by personal.mjs sync from ../entries/*.md; never edit by hand -->\n# Personal memory index\nA line that bears on the task -> read `entries/<slug>.md` beside this index first; each entry is what was true when written, so check it against its source. Repeated errors or confusing behaviour mid-task -> scan this index again.\n";
function initStore() {
  const store = personalStore(), git = findExecutable("git").exe;
  if (present(store)) return false;
  fs2.mkdirSync(path2.join(store, "entries"), { recursive: true });
  writeIfChanged(personalIndex(), INDEX_HEAD);
  for (const args of git ? [
    ["init", "-q"],
    ["add", "-A"],
    ["-c", "user.name=personal.mjs", "-c", "user.email=personal@localhost", "commit", "-q", "-m", "init"]
  ] : []) {
    const r = spawnSync(git, ["-C", store, ...args], { encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Refusal(`git ${args.at(-1) === "init" ? "commit" : args[0]} in ${store} failed: ${r.error?.message ?? r.stderr.trim()}`);
  }
  return true;
}
var linkPath = (cfg, kind) => path2.join(cfg, "rules", kind === "rules" ? NAME : `${NAME}-personal`);
var linkDir = (kind) => kind === "rules" ? path2.join(installedDir(), "shared") : path2.dirname(personalIndex());
function linkStatus(cfg, kind) {
  const p = linkPath(cfg, kind), target = linkTarget(p);
  if (!present(p)) return { status: "absent", target };
  return { status: target === null ? "real" : reaches(p, linkDir(kind)) ? "ours" : "foreign", target };
}
var rulesLinked = (cfg) => linkStatus(cfg, "rules").status === "ours";
var linkedRules = (cfg, kind) => linkStatus(cfg, kind).status === "ours" ? mdFiles(linkPath(cfg, kind)).map((f) => path2.basename(f, ".md")) : [];
function configDirs() {
  const links = readJson(path2.join(stateRoot(), "config-links.json"));
  const dirs = [...candidates().map((c) => c.dir), links.primary, ...list(links.mirrors)].filter((d) => typeof d === "string");
  return [...new Map(dirs.toReversed().map((d) => [canon(d), d])).values()].toReversed();
}
function linkGroup(cfg) {
  const m = readJson(path2.join(stateRoot(), "config-links.json")), group = m.primary ? [m.primary, ...list(m.mirrors)] : [];
  const others = group.filter((d) => canon(d) !== canon(cfg));
  return others.length < group.length ? [cfg, ...others] : [cfg];
}
var conflicts = (dirs, kind) => dirs.map((dir) => ({ dir, path: linkPath(dir, kind), ...linkStatus(dir, kind) })).filter((r) => r.status === "real" || r.status === "foreign").map((r) => ({ ...r, detail: "not ours: never replaced; move it aside or move pm-kit rules into ~/.agent-pm-kit/rules/shared/ (PMs and workers), ~/.agent-pm-kit/rules/pm/ (PMs), or ~/.agent-pm-kit/rules/worker/ (workers), then rerun" }));
function link(dirs, kind) {
  const target = linkDir(kind), want = mdFiles(target).map((f) => path2.basename(f, ".md"));
  const todo = dirs.map((d) => linkPath(d, kind)).filter((p) => !reaches(p, target));
  linkDirs(
    todo.map((p) => [p, target]),
    () => {
      for (const d of dirs) {
        const got = linkedRules(d, kind);
        if (got.join("\n") !== want.join("\n")) throw new Error(`${linkPath(d, kind)}: verify failed: loads ${got.join(", ")}; want ${want.join(", ")}`);
      }
    }
  );
  return todo;
}
function unlink(cfg, kind) {
  const out = { removed: [], kept: [] };
  for (const d of linkGroup(cfg)) {
    const p = linkPath(d, kind), { status } = linkStatus(d, kind);
    if (status === "ours") {
      removeLink(p);
      out.removed.push(p);
    } else if (status !== "absent") out.kept.push({ path: p, status });
  }
  return out;
}
var OTHER_STEPS = ["installed", "own_rules", "settings", "t3", "antigravity", "platforms", "answers"];
function applyClaude(cfg, choice, modules, keepNames) {
  const mods = modules === null ? recordedModules() : pickModules(modules), keep = pickKeep(keepNames, mods), dirs = linkGroup(cfg), importing = choice === "import";
  const blocked = importing ? [...conflicts(dirs, "rules"), ...conflicts(dirs, "personal")] : [];
  if (blocked.length) return { conflicts: blocked };
  copyRules(mods, keep);
  const linked = importing ? link(dirs, "rules") : [];
  if (!importing) unlink(cfg, "rules");
  const personal = importing ? { personal: { store_created: initStore(), linked: isDir(linkDir("personal")) ? link(dirs, "personal") : [] } } : {};
  const rec = { ...versionAndSha(mods), choice, rules: importing ? installedNames(mods) : "declined", modules: mods, offered: Object.keys(manifest()), ...keep.length ? { keep } : {} };
  updateRecord((cur) => ({ ...rec, ...Object.fromEntries(Object.entries(cur).filter(([k]) => OTHER_STEPS.includes(k))) }));
  return { linked, ...personal, ...rec };
}
function syncRules(deliver) {
  const nothing = { written: [], codex: [], recorded: false };
  if (!Array.isArray(record().installed)) return nothing;
  return withRecordLock(() => {
    const rec = record(), keep = list(rec.keep), m = manifest(), mods = recordedModules();
    if (!Array.isArray(rec.installed) || rec.installed.some((r) => typeof r !== "string" || !VALID_INSTALLED.test(r))) return nothing;
    const fresh = Array.isArray(rec.modules) ? mods.map((n) => moduleName(n, m)).filter((n) => !rec.installed.includes(n) && !isTheirs(n, rec.installed, keep)) : [];
    const installed = [...rec.installed, ...fresh];
    if (fresh.length) writeRecord({ ...rec, installed });
    const written = installed.filter((r) => !keep.includes(r) && isFile(sourceFile(r)) && writeIfChanged(installedPath(r), fs2.readFileSync(sourceFile(r))));
    const codex = deliver(sharedDelivered(mods));
    const now = record(), recorded = setUnchanged(PLUGIN_ROOT, now, m);
    if (recorded) {
      const { rules_sha } = versionAndSha(now.modules), stamp = (r) => r?.choice === "import" ? { ...r, rules_sha } : r;
      writeRecord({ ...stamp(now), ...now.platforms ? { platforms: Object.fromEntries(Object.entries(now.platforms).map(([p, r]) => [p, stamp(r)])) } : {} });
    }
    return { written, codex, recorded };
  });
}

export {
  Refusal,
  message,
  byText,
  canon,
  real,
  present,
  isFile,
  isDir,
  isLink,
  removeLink,
  linkTarget,
  reaches,
  linkDirs,
  mdFiles,
  readBytes,
  readText,
  writeIfChanged,
  each,
  failWrite,
  allOrNothing,
  writeSet,
  backupDir,
  copy,
  putBack,
  saveManifest,
  backupConfig,
  backupFiles,
  readManifest,
  restore,
  recordFile,
  record,
  updateState,
  writeRecord,
  withRecordLock,
  updateRecord,
  spans,
  sections,
  cutLines,
  norm,
  normLines,
  useModules,
  manifest,
  newModules,
  recordedModules,
  versionAndSha,
  installedPath,
  sourceFile,
  installedNames,
  copyRules,
  pickKeep,
  saveKeep,
  kitStems,
  ownShared,
  sharedDelivered,
  kitSections,
  compare,
  personalStore,
  personalIndex,
  INDEX_HEAD,
  initStore,
  rulesLinked,
  configDirs,
  linkGroup,
  unlink,
  applyClaude,
  syncRules
};
//# sourceMappingURL=chunk-M36OHHO3.mjs.map
