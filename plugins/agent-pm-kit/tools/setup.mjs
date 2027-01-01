#!/usr/bin/env node
import "../chunks/chunk-ADJ62FA4.mjs";
import {
  CODEX_KEYS,
  claudeMemory,
  filePrefix,
  keysOf,
  memoryStore,
  ownSections,
  scan,
  targets,
  tomlFlat
} from "../chunks/chunk-SJPYB4QZ.mjs";
import {
  editable,
  setKey,
  setup as setup2
} from "../chunks/chunk-ZTHNRZB3.mjs";
import "../chunks/chunk-NKQAEVWY.mjs";
import {
  HARNESSES,
  SKILL
} from "../chunks/chunk-5MLZ24VA.mjs";
import {
  dumps
} from "../chunks/chunk-X74RTGHP.mjs";
import "../chunks/chunk-ZR7IVQEX.mjs";
import {
  BCP47,
  readOptions
} from "../chunks/chunk-Y7BH2DLB.mjs";
import {
  agyPath,
  setup
} from "../chunks/chunk-SBEY4KD7.mjs";
import {
  applyPlatform,
  backupPlatform,
  dropOld,
  platformHooks,
  platformRecord,
  removePlatform,
  syncPlatform,
  updatePlatform
} from "../chunks/chunk-PTS26PL2.mjs";
import {
  Refusal,
  allOrNothing,
  applyClaude,
  backupConfig,
  backupDir,
  backupFiles,
  canon,
  compare,
  configDirs,
  copy,
  cutLines,
  each,
  failWrite,
  installedPath,
  isDir,
  isFile,
  isLink,
  kitStems,
  linkGroup,
  manifest,
  message,
  newModules,
  norm,
  pickKeep,
  present,
  putBack,
  readBytes,
  readManifest,
  readText,
  real,
  record,
  recordFile,
  recordedModules,
  removeLink,
  restore,
  rulesLinked,
  saveManifest,
  sharedDelivered,
  syncRules,
  unlink,
  updateRecord,
  updateState,
  useModules,
  withRecordLock,
  writeIfChanged,
  writeRecord,
  writeSet
} from "../chunks/chunk-M36OHHO3.mjs";
import "../chunks/chunk-E4ME4FE5.mjs";
import {
  rulesChanged
} from "../chunks/chunk-U7LJWD5X.mjs";
import {
  moduleOn
} from "../chunks/chunk-O2P4C7YV.mjs";
import {
  localPath
} from "../chunks/chunk-7BD7PJFE.mjs";
import "../chunks/chunk-X4QKC55J.mjs";
import "../chunks/chunk-CPVQB5ZM.mjs";
import {
  family
} from "../chunks/chunk-6V7HAGVA.mjs";
import {
  effective,
  forFamily,
  isDict,
  localDate,
  readJson
} from "../chunks/chunk-5U2VHOV4.mjs";
import {
  candidates
} from "../chunks/chunk-JTHPENGS.mjs";
import {
  relink,
  sameFile
} from "../chunks/chunk-NUBBQFFC.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import {
  configDir2 as configDir
} from "../chunks/chunk-2TJH4FP6.mjs";
import "../chunks/chunk-NZAMWIVQ.mjs";
import "../chunks/chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "../chunks/chunk-5IZVCS4I.mjs";
import {
  NAME,
  codexHomes,
  stateRoot
} from "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/setup-tool.ts
import path6 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/own-rules-apply.ts
import path from "node:path";
var MOVES = ["shared", "pm", "worker"];
var STAYS = ["platform", "model", "contradicts", "stays"];
function readAnswers(file) {
  let doc;
  try {
    doc = JSON.parse(readText(file));
  } catch (e) {
    throw new Refusal(`--answers ${file}: ${message(e)}`);
  }
  if (!isDict(doc) || !Object.values(doc).every(isDict)) throw new Refusal(`--answers ${file}: want {"<key>": {"sha", "answer", "slug"?, "from"?}}`);
  return doc;
}
function unreached({ platform, homes }, audience) {
  if (platform === "claude") {
    const bare = homes.filter((h) => !rulesLinked(h));
    return bare.length ? `the kit's rules are not linked into ${bare.join(", ")}` : null;
  }
  if (platformRecord(platform)?.choice !== "import") return `the kit's rules are not imported on ${platform}`;
  if (platform === "codex") {
    const ours = setup2.owned().flatMap((f) => f.status === "ours" ? [canon(f.path)] : []), bare = homes.filter((h) => !ours.includes(canon(path.join(h, "AGENTS.override.md"))));
    if (bare.length) return `no override of setup's in ${bare.join(", ")}`;
  }
  return audience === "shared" || platformRecord(`${platform}-hooks`) ? null : `${audience}/ rules reach ${platform} through the kit's hooks, which are not installed there`;
}
function problems(answers2, rows) {
  return Object.entries(answers2).flatMap(([key, a]) => {
    const row = rows.get(key), bad = (why2) => [`${key}: ${why2}`], moves = MOVES.includes(a.answer);
    if (!row) return bad("no such section now; scan again");
    if (a.sha !== row.sha) return bad("not the text the answer was given for (sha); scan and ask again");
    if (!moves && !STAYS.includes(a.answer)) return bad(`answer ${JSON.stringify(a.answer)}: want one of ${[...MOVES, ...STAYS].join(", ")}`);
    if (!moves) return a.slug !== void 0 || a.from !== void 0 ? bad(`slug and from go with ${MOVES.join(", ")}`) : [];
    if (a.from !== void 0) {
      const winner = answers2[a.from];
      if (a.slug !== void 0 || !winner || winner.from !== void 0 || winner.answer !== a.answer) return bad("from: want the key of a section answered with the same move, and no slug");
    } else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.slug ?? "")) return bad("a move needs a slug: a-z, 0-9 and single hyphens");
    const why = unreached(row.target, a.answer);
    return why ? bad(`would load no more: ${why}`) : [];
  });
}
function movesOf(answers2, rows) {
  const groups = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const a = answers2[r.key];
    if (!a || !MOVES.includes(a.answer)) continue;
    const rule = `${a.answer}/${a.slug ?? answers2[a.from].slug}`;
    groups.set(rule, [...groups.get(rule) ?? [], r]);
  }
  const taken = [...kitStems(), "personal"];
  return [...groups].map(([rule, group]) => {
    const texts2 = group.filter((r) => answers2[r.key].from === void 0).filter((r, i, all) => all.findIndex((o) => o.sha === r.sha) === i), twice = texts2.find((r) => texts2.some((o) => o !== r && norm(o.title) === norm(r.title)));
    if (taken.includes(rule.split("/")[1])) throw new Refusal(`${rule}: the kit uses this name; take another slug`);
    if (present(installedPath(rule))) throw new Refusal(`${installedPath(rule)} exists; take another slug`);
    if (twice) throw new Refusal(`${rule}: two texts under the heading ${JSON.stringify(twice.title)}; the person picks one, the other gets "from"`);
    return { rule, rows: group, text: `${texts2.map((r) => r.text).join("\n\n")}
` };
  });
}
function cutsOf(moved) {
  return [...new Set(moved.map((r) => r.target))].flatMap((t) => {
    const data = cutLines(
      t.paths[0],
      moved.filter((r) => r.target === t)
    );
    return t.paths.map((p) => [real(p), data]);
  });
}
function recordOf(answers2, files, left) {
  const old = record().own_rules ?? {}, at = (/* @__PURE__ */ new Date()).toISOString(), unseen = Object.entries(old).filter(([k]) => !files.some((t) => k.startsWith(filePrefix(t))));
  const rows = files.flatMap((t) => {
    const keyOf = keysOf(t);
    return left.filter((r) => r.target === t).map((r) => {
      const a = answers2[r.key];
      return [keyOf(r.title), a ? { sha: a.sha, answer: a.answer, at } : old[r.key]];
    }).filter(([, row]) => row !== void 0);
  });
  return Object.fromEntries([...unseen, ...rows]);
}
function deliver(own_rules, moved) {
  const mods = recordedModules(), imported = moved ? [setup2, setup].filter((p) => platformRecord(p.name)?.choice === "import") : [], checks = imported.map((p) => p.check(mods, pickKeep(null, mods))), conflicts = checks.flatMap((c) => c.conflicts);
  if (conflicts.length) throw new Refusal(`${conflicts.map((c) => `${c.path}: ${c.detail}`).join("; ")}; nothing written`);
  return allOrNothing(
    imported.flatMap((p) => p.owned().map((f) => f.path)),
    () => {
      for (const p of imported) syncPlatform(p, sharedDelivered(mods));
      writeRecord({ ...record(), own_rules });
      return Object.assign({}, ...checks.map((c) => c.report));
    }
  );
}
function applyAnswers(file, write) {
  const answers2 = readAnswers(file);
  const step = () => {
    const files = targets(), rows = ownSections(files), bad = problems(answers2, new Map(rows.map((r) => [r.key, r])));
    if (bad.length) throw new Refusal(`${bad.join("\n  ")}
nothing written`);
    const moves = movesOf(answers2, rows), moved = moves.flatMap((m) => m.rows), left = rows.filter((r) => !moved.includes(r));
    const out = {
      moves: moves.map((m) => ({
        to: installedPath(m.rule),
        cut: m.rows.map((r) => ({ title: r.title, paths: r.target.paths })),
        also_in: left.filter((r) => m.rows.some((o) => o.sha === r.sha || r.title && norm(o.title) === norm(r.title))).map((r) => r.key)
      })),
      stay: Object.entries(answers2).filter(([, a]) => STAYS.includes(a.answer)).map(([key, a]) => ({ key, answer: a.answer }))
    };
    if (!write) return { written: false, ...out };
    const plan = [...moves.map((m) => [installedPath(m.rule), m.text]), ...cutsOf(moved)], names2 = plan.map(([p]) => p), backup = moves.length ? { backup: backupFiles(names2) } : {};
    const totals = allOrNothing([...names2, recordFile()], () => {
      writeSet(plan);
      return deliver(recordOf(answers2, files, left), moves.length > 0);
    });
    return { written: true, ...backup, ...out, ...totals };
  };
  return write ? withRecordLock(step) : step();
}

// plugins/agent-pm-kit/lib/setup-answers.ts
import path2 from "node:path";
function recordT3(t3) {
  updateRecord((rec) => ({ ...rec, t3 }));
  return { t3 };
}
var isTag = (tag) => tag === "" || BCP47.test(tag);
function language(tag) {
  if (tag === void 0) return { reply_language: readOptions().reply_language ?? null };
  updateState("options.json", (now) => ({ ...now, reply_language: tag }));
  return { reply_language: tag };
}
function antigravity(yes2) {
  const agy = agyPath();
  if (yes2 === void 0) return { agy };
  if (yes2) {
    if (agy === null) throw new Refusal("antigravity: agy not found on PATH or in the installer's directory; install the Antigravity CLI, then rerun");
    updateState("tools.json", (now) => ({ ...now, agy: path2.resolve(agy) }));
  }
  updateRecord((rec) => ({ ...rec, antigravity: yes2 }));
  return { antigravity: yes2, agy: yes2 ? agy : null };
}
var yes = (v) => typeof v === "boolean" ? v ? "yes" : "no" : null;
var strings = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
var isSearch = (module) => module.startsWith("code-search-");
var worker = (harness) => ({ by: `config.mjs set ${HARNESSES}`, read: (_, stamped) => strings(effective(SKILL)[HARNESSES]).includes(harness) ? "yes" : stamped ? "no" : null });
function benchlm() {
  const doc = readJson(localPath());
  return Object.keys(doc).length ? yes(strings(doc.optional).includes("benchlm")) : null;
}
var ANSWER_HOMES = {
  language: { by: "language <tag>", read: () => readOptions().reply_language },
  rules: { by: "apply --choice", read: (rec) => rec.choice },
  modules: { by: "apply --modules", read: (rec) => Array.isArray(rec.modules) ? strings(rec.modules).filter((m) => !isSearch(m)) : null },
  "code-search": { by: "apply --modules", read: (rec) => strings(rec.offered).some(isSearch) ? strings(rec.modules).find(isSearch) ?? "none" : null },
  "rules-codex": { by: "apply --platform codex --choice", read: (rec) => rec.platforms?.codex?.choice },
  "rules-antigravity": { by: "apply --platform antigravity --choice", read: (rec) => rec.platforms?.antigravity?.choice },
  t3: { by: "t3 yes|no", read: (rec) => yes(rec.t3) },
  "agy-quota": { by: "antigravity yes|no", read: (rec) => yes(rec.antigravity) },
  benchlm: { by: "bench_fetch.mjs refresh --benchlm yes|no", read: benchlm },
  "worker-codex": worker("codex"),
  "worker-antigravity": worker("antigravity"),
  "worker-claude": worker("claude-code")
};
var questions = () => Object.fromEntries([...readText(path2.join(PLUGIN_ROOT, "skills", "setup", "SKILL.md")).matchAll(/^- `([a-z0-9-]+)@(\d+)`/gm)].map((m) => [m[1], Number(m[2])]));
var pluginVersion = () => readJson(path2.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).version;
var homeOf = (id) => Object.hasOwn(ANSWER_HOMES, id) ? ANSWER_HOMES[id] : void 0;
function answered(rec) {
  const stamps = isDict(rec.answers) ? rec.answers : {}, out = {};
  for (const id of /* @__PURE__ */ new Set([...Object.keys(ANSWER_HOMES), ...Object.keys(stamps)])) {
    const stamp = isDict(stamps[id]) ? stamps[id] : null, home = homeOf(id), answer = home ? home.read(rec, stamp !== null) : stamp?.answer;
    if (answer !== null && answer !== void 0) out[id] = { rev: null, ...stamp, answer };
  }
  return out;
}
var openQuestions = (asked, given) => Object.keys(asked).filter((id) => !Object.hasOwn(given, id) || (given[id].rev ?? 1) < asked[id]);
function answersReport() {
  const rec = record(), answers2 = answered(rec);
  return { version: pluginVersion(), setup_version: rec.version ?? null, rules_changed: rulesChanged(PLUGIN_ROOT, rec), new_modules: newModules(), keep: rec.keep ?? [], answers: answers2, open: openQuestions(questions(), answers2) };
}
function recordAnswers(items) {
  const asked = questions(), stamp = { date: localDate(), version: pluginVersion() };
  updateRecord((rec) => {
    const answers2 = isDict(rec.answers) ? { ...rec.answers } : {};
    for (const item of items) {
      const [id = "", answer, ...rest] = item.split("="), home = homeOf(id);
      if (!Object.hasOwn(asked, id)) throw new Refusal(`answers ${item}: no such question; known: ${Object.keys(asked).join(", ")}`);
      if (home && answer !== void 0) throw new Refusal(`answers ${item}: this answer is stored by \`${home.by}\`; run that, then pass ${id} alone`);
      if (home && (home.read(rec, true) ?? null) === null) throw new Refusal(`answers ${id}: no answer stored yet; run \`${home.by}\` first`);
      if (!home && (rest.length || answer !== "yes" && answer !== "no")) throw new Refusal(`answers ${item}: want ${id}=yes or ${id}=no`);
      answers2[id] = { rev: asked[id], ...home ? {} : { answer }, ...stamp };
    }
    return { ...rec, answers: answers2 };
  });
}

// plugins/agent-pm-kit/lib/setup-links.ts
import fs from "node:fs";
import path3 from "node:path";
var FILES = ["CLAUDE.md", "settings.json"];
var DIRS = ["plugins", "skills", "agents", "commands"];
var DEFAULT_SHARE = [...FILES, ...DIRS];
var SHAREABLE = [...DEFAULT_SHARE, "projects"];
var STATE_FILES = ["config-links.json", "config-links.state"];
var fake = /* @__PURE__ */ new Set();
var fakeVolume = (p) => {
  fake.add(canon(p));
};
var volume = (p) => fake.has(canon(p)) ? canon(p) : fs.statSync(p, { bigint: true }).dev;
var same = (a, b) => fs.existsSync(a) && fs.existsSync(b) && sameFile(a, b);
function linkRow(primary, mirror, item) {
  const kind = FILES.includes(item) ? "file" : "dir", src = path3.join(primary, item), dst = path3.join(mirror, item);
  const row = (status, detail) => ({ item, kind, primary: src, mirror: dst, status, detail });
  if (!(kind === "file" ? isFile : isDir)(src)) return present(dst) ? row("primary-lacks", "mirror has it, primary does not: move it into the primary, or pick this dir as primary") : row("absent", "neither has it: not shared");
  if (!present(dst)) return row("new", "link will be created");
  if (same(src, dst)) return row("linked", "already shared");
  if (isLink(dst)) return row("foreign-link", "points elsewhere: not touched; this dir is excluded");
  if (isDir(dst) !== (kind === "dir")) return row("type-mismatch", "file/dir kind differs: not touched; this dir is excluded");
  if (kind === "dir") return fs.readdirSync(dst).length ? row("real-dir", "has contents: not touched; move them into the primary, then rerun") : row("empty-dir", "empty: removed, then linked");
  const a = readBytes(src), b = readBytes(dst);
  if (a.equals(b)) return row("identical", "same bytes: backed up, then linked");
  return { ...row("differs", "different bytes: not touched; keep one, copy it over the other, then rerun"), primary_text: a.toString("utf8"), mirror_text: b.toString("utf8") };
}
function linkPlan(primary, dirs, share) {
  return dirs.filter((d) => canon(d) !== canon(primary)).map((dir) => {
    const items = share.map((n) => linkRow(primary, dir, n)), blocked = items.filter((r) => r.status === "foreign-link" || r.status === "type-mismatch").map((r) => `${r.item}: ${r.status}`);
    const excluded = volume(primary) !== volume(dir) ? "other volume: hard links need one volume; excluded" : blocked.length ? `blocked (${blocked.join(", ")}); excluded until fixed` : null;
    return { dir, excluded, items };
  });
}
function findDir(dirs, arg) {
  const hit = dirs.find((d) => canon(d) === canon(arg));
  if (hit === void 0) throw new Refusal(`${arg} is not a config dir of this account set: ${dirs.join(", ")}`);
  return hit;
}
function applyLinks(primary, dirs, share) {
  const plan = linkPlan(primary, dirs, share), file = path3.join(stateRoot(), STATE_FILES[0]);
  const text2 = `${JSON.stringify(
    {
      primary,
      mirrors: plan.filter((m) => !m.excluded).map((m) => m.dir),
      hardlinks: share.filter((n) => FILES.includes(n) && isFile(path3.join(primary, n))),
      junctions: share.filter((n) => !FILES.includes(n) && isDir(path3.join(primary, n)))
    },
    null,
    1
  )}
`;
  const due = plan.flatMap((m, k) => m.excluded ? [] : m.items.filter((r) => ["new", "identical", "empty-dir"].includes(r.status)).map((r) => ({ k, mirror: m.dir, r })));
  const manifest_changed = readBytes(file)?.toString("utf8") !== text2, backup = due.length || manifest_changed ? backupLinks(primary, due) : null;
  try {
    for (const { r } of due) if (r.status === "empty-dir") fs.rmdirSync(r.mirror);
    writeSet([[file, text2]]);
    const done = relink();
    return { primary, backup, manifest_changed, mirrors: plan.map((m) => ({ ...m, items: m.items.map(({ item, status, detail }) => ({ item, status, detail })) })), relink: { rc: done.not_fixed.length ? 1 : 0, ...done } };
  } catch (e) {
    if (backup)
      try {
        restoreLinks(backup, JSON.parse(fs.readFileSync(path3.join(backup, "manifest.json"), "utf8")));
      } catch (r) {
        throw new Error(`${message(e)}; rollback incomplete, backup ${backup}: ${message(r)}`);
      }
    throw e;
  }
}
function backupLinks(primary, due) {
  const dir = backupDir(), files = {};
  for (const n of STATE_FILES) if (files[n] = isFile(path3.join(stateRoot(), n))) copy(path3.join(stateRoot(), n), path3.join(dir, n));
  return saveManifest(dir, {
    kind: "links",
    primary,
    files,
    items: due.map(({ k, mirror, r }) => {
      const row = { mirror, item: r.item, before: r.status === "identical" ? "file" : r.status === "empty-dir" ? "empty-dir" : "absent" };
      if (row.before !== "file") return row;
      const saved = `mirror${k}-${r.item}`;
      copy(r.mirror, path3.join(dir, saved));
      return { ...row, saved };
    })
  });
}
function restoreLinks(dir, m) {
  return each([
    ...m.items.map(
      (r) => [
        path3.join(r.mirror, r.item),
        () => {
          const src = path3.join(m.primary, r.item), dst = path3.join(r.mirror, r.item), acts = [];
          if (same(src, dst)) {
            removeLink(dst);
            acts.push("link removed");
          }
          if (!present(dst) && r.before === "file") {
            putBack(path3.join(dir, r.saved), dst);
            acts.push("restored");
          }
          if (!present(dst) && r.before === "empty-dir") {
            fs.mkdirSync(dst);
            acts.push("empty dir restored");
          }
          return acts.length ? acts : ["unchanged"];
        }
      ]
    ),
    ...Object.entries(m.files).map(
      ([n, existed]) => [
        path3.join(stateRoot(), n),
        () => {
          const p = path3.join(stateRoot(), n);
          if (existed) {
            putBack(path3.join(dir, n), p);
            return ["restored"];
          }
          if (!present(p)) return ["unchanged"];
          fs.unlinkSync(p);
          return ["removed"];
        }
      ]
    )
  ]);
}

// plugins/agent-pm-kit/lib/setup-memory.ts
import crypto from "node:crypto";
import path4 from "node:path";
var sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
function exact(file) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readBytes(file) ?? Buffer.alloc(0));
  } catch (e) {
    throw new Refusal(`memory off: ${file}: ${message(e)}; nothing written`);
  }
}
var POOL = "Knowledge Items: one global pool";
var stored = (root) => claudeMemory(root).flatMap(({ dir, files }) => files.map((f) => path4.join(memoryStore(dir, root), f)));
var value = (raw) => raw === void 0 ? null : raw === "true" ? true : raw === "false" ? false : raw;
function memoryStatus(root) {
  const rule = agyRule(root);
  return {
    project: root,
    claude: claudeMemory(root).map(({ dir, on, files }) => ({ dir, on, files: files.map((f) => path4.join(memoryStore(dir, root), f)) })),
    codex: {
      homes: codexHomes().map((home) => {
        const flat = tomlFlat((readBytes(configToml(home))?.toString("utf8") ?? "").replace(/^\uFEFF/, "")), keys = Object.fromEntries(CODEX_KEYS.map((k) => [k, value(flat[k])]));
        return { home, keys, on: Object.values(keys).includes(true) };
      })
    },
    antigravity: { present: setup.present(), rule: readBytes(rule)?.toString("utf8") === AGY_RULE ? rule : null, store: `${POOL}, entries not identifiable per project` }
  };
}
var memoryList = (root) => ({ claude: stored(root), codex: "memories are global per Codex home; entries not identifiable per project", antigravity: `${POOL}; entries not identifiable per project` });
function addFalse(text2, key) {
  const nl = text2.includes("\r\n") ? "\r\n" : "\n", body = text2.trimEnd();
  if (!body) return `{${nl}  "${key}": false${nl}}${nl}`;
  const tail = text2.slice(body.length), inner = body.slice(0, -1).trimEnd(), sep = inner.endsWith("{") ? "" : ",";
  if (!body.includes("\n")) return `${inner}${sep}"${key}":false}${tail}`;
  return `${inner}${sep}${nl}${/\n([ \t]+)\S/.exec(text2)?.[1] ?? "  "}"${key}": false${nl}}${tail}`;
}
var CLAUDE_KEY = "autoMemoryEnabled";
function claudeOff(files) {
  const out = { plan: [], conflicts: [] };
  for (const file of files) {
    const raw = exact(file), bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "", text2 = raw.slice(bom.length), stop = (why) => {
      throw new Refusal(`memory off --platform claude: ${file} ${why}; nothing written`);
    };
    let doc = {};
    try {
      if (text2.trim()) doc = JSON.parse(text2);
    } catch (e) {
      stop(`is not valid JSON (${message(e)})`);
    }
    if (!isDict(doc)) return stop("is not a JSON object");
    if (!Object.hasOwn(doc, CLAUDE_KEY)) out.plan.push([file, bom + addFalse(text2, CLAUDE_KEY)]);
    else if (doc[CLAUDE_KEY] !== false) out.conflicts.push({ path: file, [CLAUDE_KEY]: doc[CLAUDE_KEY] });
  }
  return out;
}
var configToml = (home) => path4.join(home, "config.toml");
var TABLE_KEYS = CODEX_KEYS.map((k) => k.split("."));
function codexOff(files) {
  const out = { plan: [], conflicts: [] };
  for (const file of files) {
    const raw = exact(file), bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "", text2 = raw.slice(bom.length);
    if (TABLE_KEYS.every(([t, k]) => editable(text2, t, k))) out.plan.push([file, bom + TABLE_KEYS.reduce((s, [t, k]) => setKey(s, t, k, "false"), text2)]);
    else out.conflicts.push({ path: file, detail: `[features] or [memories] is written in a form setup does not edit: set ${CODEX_KEYS.join(", ")} to false by hand` });
  }
  return out;
}
var AGY_RULE = "---\ntrigger: always_on\n---\n\nDo not store facts about this project in Antigravity's native memory (Knowledge Items, the memory_write tool, MEMORY.md): they live in docs/.agent of this project, where every platform's agent reads them.\n";
var agyRule = (root) => path4.join(root, ".agents", "rules", `${NAME}-memory.md`);
var agyOff = (files) => ({
  plan: files.filter((f) => readBytes(f) === null).map((f) => [f, AGY_RULE]),
  conflicts: files.filter((f) => ![void 0, AGY_RULE].includes(readBytes(f)?.toString("utf8")))
});
var SWITCHES = {
  claude: { record: "memory-claude", files: (_, cfg) => linkGroup(cfg).map((d) => path4.join(d, "settings.json")), change: claudeOff },
  codex: { record: "memory-codex-home", files: () => codexHomes().map(configToml), change: codexOff },
  antigravity: { record: "memory-antigravity", files: (root) => [agyRule(root)], change: agyOff }
};
function memoryOff(platform, root, cfg) {
  const { record: record2, files, change } = SWITCHES[platform], targets2 = files(root, cfg), backup = backupFiles(targets2), { plan, conflicts } = change(targets2);
  let written = [];
  const due = plan.filter(([file, text2]) => exact(file) !== text2 || readBytes(file) === null);
  if (due.length)
    updatePlatform(record2, (now) => {
      const was = new Map(due.map(([file]) => [file, readBytes(file) === null ? null : exact(file)]));
      written = writeSet(due);
      return { ...now, ...Object.fromEntries(due.filter(([file]) => written.includes(file)).map(([file, text2]) => [canon(file), { was: now[canon(file)] ? now[canon(file)].was : was.get(file), now: sha(text2) }])) };
    });
  return { backup, written, conflicts };
}
function memoryRemove() {
  const out = { reverted: [], kept: [] };
  for (const { record: record2 } of Object.values(SWITCHES).filter((s) => platformRecord(s.record)))
    updatePlatform(record2, (now) => {
      const ours = ([file, r]) => {
        const data = readBytes(file);
        return data !== null && sha(data) === r.now;
      };
      const rows = Object.entries(now), back = rows.filter(ours);
      writeSet(back.map(([file, r]) => [file, r.was]));
      out.reverted.push(...back.map(([file]) => file));
      out.kept.push(...rows.filter((r) => !back.includes(r)).map(([file]) => file));
      return null;
    });
  return out;
}
function memoryDelete(root, files) {
  const known = new Set(stored(root).map(canon)), bad = files.filter((f) => !known.has(canon(f)));
  if (bad.length) throw new Refusal(`memory delete: not a file of this project's Claude memory store: ${bad.join(", ")}; see \`memory list\``);
  const backup = backupFiles(files);
  writeSet(files.map((f) => [f, null]));
  return { backup, deleted: files };
}

// plugins/agent-pm-kit/lib/setup-settings.ts
import fs2 from "node:fs";
import path5 from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
var fileOf = (cfg) => path5.join(cfg, "settings.json");
var read = (cfg) => {
  const text2 = readText(fileOf(cfg));
  return text2.trim() ? JSON.parse(text2) : {};
};
var save = (cfg, s) => writeIfChanged(fileOf(cfg), `${JSON.stringify(s, null, 2)}
`);
function merge(cur, snip, keys, take, out) {
  for (const [k, v] of Object.entries(snip)) {
    const at = [...keys, k], dotted = at.join(".");
    if (!Object.hasOwn(cur, k)) {
      cur[k] = v;
      out.added.push(dotted);
      out.ops.push({ op: "set", path: at, value: v });
    } else if (isDict(v) && isDict(cur[k])) merge(cur[k], v, at, take, out);
    else if (Array.isArray(v) && Array.isArray(cur[k])) {
      for (const item of v.filter((x) => !cur[k].some((y) => equal(x, y)))) {
        cur[k].push(item);
        out.added.push(`${dotted}[]=${dumps(item)}`);
        out.ops.push({ op: "append", path: at, item });
      }
    } else if (!equal(cur[k], v)) {
      if (take.includes(dotted)) {
        out.taken.push({ path: dotted, was: cur[k], now: v });
        out.ops.push({ op: "take", path: at, was: cur[k], now: v });
        cur[k] = v;
      } else out.conflicts.push({ path: dotted, current: cur[k], snippet: v });
    }
  }
}
function mergeSettings(cfg, keys, take) {
  const snippets = JSON.parse(fs2.readFileSync(path5.join(PLUGIN_ROOT, "settings", "snippets.json"), "utf8")), missing = keys.filter((k) => !Object.hasOwn(snippets, k));
  if (missing.length) throw new Refusal(`no snippet for: ${missing.join(", ")}; have: ${Object.keys(snippets).join(", ")}`);
  const m = manifest(), owner = new Map(Object.entries(m).flatMap(([n, e]) => e.settings_keys.map((k) => [k, n])));
  const wanted = keys.length ? keys : Object.keys(snippets), off = wanted.filter((k) => owner.has(k) && !moduleOn(owner.get(k), stateRoot(), PLUGIN_ROOT, m));
  const undone = off.length ? revertSettings(cfg, off) : null;
  const existed = readBytes(fileOf(cfg)) !== null, cur = read(cfg), orig = structuredClone(cur), out = { added: [], taken: [], conflicts: [], ops: [] };
  merge(cur, Object.fromEntries(wanted.filter((k) => !off.includes(k)).map((k) => [k, snippets[k]])), [], take, out);
  const changed = !equal(cur, orig) && save(cfg, cur), { ops, ...report2 } = out;
  if (ops.length)
    updateRecord((rec) => {
      const mine = rec.settings?.[canon(cfg)] ?? { created: !existed, ops: [] };
      return { ...rec, settings: { ...rec.settings, [canon(cfg)]: { ...mine, ops: [...mine.ops, ...ops] } } };
    });
  return { ...report2, changed, ...off.length ? { skipped: off.map((key) => ({ key, module: owner.get(key) })), off_reverted: undone } : {} };
}
function undo(cur, op) {
  const k = op.path.at(-1), parent = op.path.slice(0, -1).reduce((o, x) => isDict(o) ? o[x] : void 0, cur);
  if (!isDict(parent) || !Object.hasOwn(parent, k)) return false;
  if (op.op === "append") {
    const i = Array.isArray(parent[k]) ? parent[k].findIndex((x) => equal(x, op.item)) : -1;
    if (i >= 0) parent[k].splice(i, 1);
    return i >= 0;
  }
  if (!equal(parent[k], op.op === "set" ? op.value : op.now)) return false;
  if (op.op === "set") delete parent[k];
  else parent[k] = op.was;
  return true;
}
function revertSettings(cfg, only) {
  const out = { reverted: [], kept: [] }, id = canon(cfg);
  if (!record().settings?.[id]) return out;
  updateRecord((rec) => {
    const mine = rec.settings?.[id];
    if (!mine) return rec;
    const due = (op) => !only || only.includes(op.path[0]), rest = mine.ops.filter((op) => !due(op));
    if (only && rest.length === mine.ops.length) return rec;
    const cur = read(cfg), orig = structuredClone(cur);
    for (const op of mine.ops.filter(due).reverse()) out[undo(cur, op) ? "reverted" : "kept"].push(op.path.join(".") + (op.op === "append" ? `[]=${dumps(op.item)}` : ""));
    if (mine.created && equal(cur, {})) fs2.rmSync(fileOf(cfg), { force: true });
    else if (!equal(cur, orig)) save(cfg, cur);
    const { [id]: _, ...others } = rec.settings, settings = rest.length ? { ...others, [id]: { ...mine, ops: rest } } : others, { settings: __, ...bare } = rec;
    return Object.keys(settings).length ? { ...bare, settings } : bare;
  });
  return out;
}
var COMPACTS_BEFORE_K = 33;
function autoCompact() {
  const bands = effective("delegation-orchestrator")["context.bands_k"];
  const below = (window, families) => Object.fromEntries(
    families.flatMap((f) => {
      const stop = forFamily(bands, f)?.[2];
      return typeof window === "number" && typeof stop === "number" && window / 1e3 - COMPACTS_BEFORE_K < stop ? [[f, { stop_k: stop, window_k: stop + COMPACTS_BEFORE_K }]] : [];
    })
  );
  const row = (model, window, families) => ({ model, window_k: typeof window === "number" ? window / 1e3 : "auto", below: below(window, families) });
  return {
    bands_k: bands,
    dirs: configDirs().map((dir) => {
      const s = read(dir), own = Object.entries(isDict(s.modelSettings) ? s.modelSettings : {}).filter(([, m]) => m?.autoCompactWindow !== void 0);
      return { dir, windows: [row(null, s.autoCompactWindow, Object.keys(bands)), ...own.map(([model, m]) => row(model, m.autoCompactWindow, [family(model) ?? "default"]))] };
    })
  };
}

// plugins/agent-pm-kit/lib/setup-tool.ts
var UsageError = class extends Error {
};
var MODES = ["backup", "restore", "compare", "apply", "remove", "settings", "drop-old", "hooks", "sync", "own-rules", "auto-compact", "links", "memory", "language", "t3", "antigravity", "answers"];
var PLATFORMS = { claude: null, antigravity: setup, codex: setup2 };
var HELP = `usage: setup.mjs {${MODES.join(",")}} [path] [options]

Deterministic steps of the setup skill. State = ~/.agent-pm-kit. Output: JSON (backup: a dir). Exit code 1: refused, or conflicts that are the person's files; 2: usage. A failed write puts every file of that step back.

  backup             copies CLAUDE.md + settings.json (--platform: every file setup may write there) to <state>/backup/<time>/, prints the dir
  restore DIR        puts a backup back byte-identical, removes what did not exist; DIR of links apply undoes the links
  compare            one row per rule section: new | same | differs (both texts) | imported; the person's files in <state>/rules: foreign | shadowed. --platform: that platform's files and older_pm_kit sections
  apply              installs core rules + the chosen modules into <state>/rules/{shared,pm,worker}, records them; import links them (--platform: writes that platform's files) and creates the personal store, skip records "declined"
  sync               installed copies, Codex overrides and skill links, and Antigravity files follow this plugin's texts (run by the session-start hook)
  remove             takes out setup's own links and settings changes (--platform: its files); never <state>/personal
  drop-old           cuts older pm-kit sections from the platform's instruction files; backup first
  settings           merges settings/snippets.json into settings.json; a different scalar is a conflict. --platform codex: the deny list as rules/agent-pm-kit.rules
  hooks              adds the kit's hooks to the hook files of --platform codex | antigravity
  own-rules scan     sections of the person's own instruction files on every platform; read-only
  own-rules apply    moves the sections of --answers into <state>/rules/{shared,pm,worker} and records every answer; a dry run without --write, backup first with it
  auto-compact       each Claude config dir's auto-compact windows beside the PM's context bands; read-only
  links plan|apply   one setup for several Claude config dirs: files as hard links, dirs as junctions to --primary. Without --primary plan lists the dirs
  memory status|list|off|delete|remove  platform memory of a project: show; its Claude store files; off for --platform (claude and codex: every project); delete --files; undo off where the file is unchanged
  language [TAG]     reply language, a BCP-47 tag or "" for none; no TAG shows it
  t3 yes|no          records whether the person uses T3 Code
  antigravity [yes|no]  records the quota sample through agy; no answer looks for agy
  answers [ID=yes|no | ID ...]  records answers to the setup skill's questions with revision, date and version (bare ID: the answer another verb stored), then prints the recorded ones and those open: never answered, or answered to an earlier revision

  --platform P       backup, compare, apply, remove, settings, drop-old, hooks, memory off: claude (default) | antigravity | codex
  --config-dir DIR   Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)
  --choice C         apply: import | skip
  --modules a,b      apply: module names ("" = none; omitted = the recorded set)
  --keep a,b         apply: installed rule names whose file is the person's ("" = none; omitted = the recorded set)
  --writable-root N=yes|no  apply --platform codex, repeatable: let Codex write a kit dir (personal), or take that back
  --sections a,b     drop-old: titles compare lists as "differs", dropped too
  --remove           hooks: take out the hooks setup recorded
  --keys a,b         settings: top-level snippet keys (default: all)
  --take a.b,c       settings: dotted paths whose snippet value replaces a different one
  --primary DIR      links: the config dir that keeps the files
  --share a,b        links: items (default: ${DEFAULT_SHARE.join(",")}; projects shares session history)
  --answers FILE     own-rules apply: JSON {"<scan key>": {"sha": <scan sha>, "answer": shared|pm|worker|platform|model|contradicts|stays, "slug": rule file name of a move, "from": instead of slug, the key whose text replaces this one}}
  --write            own-rules apply: write it
  --project ROOT     memory: the main checkout (default: cwd)
  --files a,b        memory delete: files memory list shows

Reads: rules/, skills/setup/SKILL.md, settings/snippets.json, .claude-plugin/plugin.json, every Claude config dir, Codex home and ~/.gemini, <state>/{setup.json,config-links.json,options.json,tools.json,routing/benchmarks.local.json,delegation-orchestrator/config.json}, PATH
Writes: <state>/{rules,personal,backup,setup.json,config-links.json,config-links.state,options.json,tools.json}, <config>/{settings.json,rules/agent-pm-kit*} and the linked items, <codex home>/{AGENTS.override.md,rules/agent-pm-kit.rules,config.toml,hooks.json}, ~/.agents/skills/<kit skill> (links), ~/.gemini/config/{rules/agent-pm-kit-*.md,hooks.json}, <T3 instance>/config/hooks.json, <project>/.agents/rules/agent-pm-kit-memory.md; drop-old: AGENTS.md, GEMINI.md; own-rules apply: the person's instruction files of every platform
Default: mutating
`;
var text = { type: "string" };
var texts = { type: "string", multiple: true };
var OPTIONS = {
  platform: text,
  "writable-root": texts,
  sections: text,
  remove: { type: "boolean" },
  "config-dir": text,
  choice: text,
  modules: text,
  keep: text,
  keys: text,
  take: text,
  primary: text,
  share: text,
  project: text,
  files: text,
  answers: text,
  write: { type: "boolean" },
  "fake-modules": text,
  "fake-volume": texts,
  "fail-write": texts,
  help: { type: "boolean", short: "h" }
};
var isPlatform = (s) => Object.hasOwn(PLATFORMS, s);
var say = (s) => {
  process.stdout.write(`${s}
`);
};
var emit = (v) => say(JSON.stringify(v, null, 1));
var names = (s) => s === void 0 ? null : split(s);
var split = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
var picked = (choice) => {
  if (choice !== "import" && choice !== "skip") throw new UsageError("apply needs --choice import or skip");
  return choice;
};
function yesNo(verb, arg, optional = false) {
  if (arg !== "yes" && arg !== "no" && !(optional && arg === void 0)) throw new UsageError(`${verb} ${optional ? "takes yes, no or nothing" : "needs yes or no"}`);
  return arg === void 0 ? void 0 : arg === "yes";
}
function report(out) {
  emit(out);
  return out.conflicts?.length || out.writable_roots?.conflicts.length || out.relink?.rc ? 1 : 0;
}
function applying(what, step) {
  try {
    return report(step());
  } catch (e) {
    if (e instanceof Refusal || !isFailure(e)) throw e;
    throw new Refusal(`failed, every ${what} put back as it was: ${message(e)}`);
  }
}
var isFailure = (e) => e instanceof Error && (e.constructor === Error || "code" in e);
function answers(p, items) {
  if (items.length && !p.rootNames) throw new Refusal("--writable-root: Codex only (a Codex sandbox grant)");
  return Object.fromEntries(
    items.map((item) => {
      const m = /^(.*?)=(yes|no)$/.exec(item);
      if (!m || !p.rootNames.includes(m[1])) throw new Refusal(`--writable-root ${item}: want NAME=yes|no, NAME one of ${p.rootNames.join(", ")}`);
      return [m[1], m[2] === "yes"];
    })
  );
}
function links(step, { primary: given, share: items }) {
  if (step !== "plan" && step !== "apply") throw new UsageError("links needs plan or apply");
  const share = split(items ?? "").length ? split(items) : DEFAULT_SHARE, bad = share.filter((n) => !SHAREABLE.includes(n)), dirs = candidates().map((c) => c.dir);
  if (bad.length) throw new UsageError(`--share: not shareable: ${bad.join(", ")}; allowed: ${SHAREABLE.join(", ")} (login state is never linked)`);
  if (dirs.length < 2) {
    emit({ needed: false, dirs });
    return 0;
  }
  if (!given) {
    if (step === "apply") throw new UsageError("links apply needs --primary DIR (see links plan)");
    emit({ needed: true, dirs, primary: null });
    return 0;
  }
  const primary = findDir(dirs, given);
  if (step === "plan") {
    emit({ needed: true, dirs, primary, share, mirrors: linkPlan(primary, dirs, share) });
    return 0;
  }
  return applying("link", () => applyLinks(primary, dirs, share));
}
function memory(step, platform, root, cfg, files) {
  switch (step) {
    case "status":
      emit(memoryStatus(root));
      return 0;
    case "list":
      emit(memoryList(root));
      return 0;
    case "off":
      return applying("file", () => memoryOff(platform, root, cfg));
    case "delete":
      return applying("file", () => memoryDelete(root, files));
    case "remove":
      return applying("file", () => memoryRemove());
    default:
      throw new UsageError("memory needs status, off, list, delete or remove");
  }
}
function run(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError(message(e));
  }
  const {
    values: v,
    positionals: [mode, arg, ...more]
  } = parsed;
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (mode === void 0 || !MODES.includes(mode) || more.length && mode !== "answers") throw new UsageError(mode === void 0 ? "mode required" : `invalid arguments: ${[mode, ...more].join(" ")}`);
  for (const k of ["modules", "keep"]) if (v[k] !== void 0 && mode !== "apply") throw new UsageError(`--${k} goes with apply`);
  if (v["fake-modules"]) useModules(v["fake-modules"]);
  v["fail-write"]?.forEach(failWrite);
  if ((v.write || v.answers !== void 0) && !(mode === "own-rules" && arg === "apply")) throw new UsageError("--answers and --write go with own-rules apply");
  if (v.remove && mode !== "hooks") throw new UsageError("--remove goes with hooks");
  v["fake-volume"]?.forEach(fakeVolume);
  if (!isPlatform(v.platform ?? "claude")) throw new UsageError(`--platform takes ${Object.keys(PLATFORMS).join(", ")}`);
  const cfg = v["config-dir"] || configDir(), platform = v.platform ?? "claude", p = PLATFORMS[platform];
  if (p)
    switch (mode) {
      case "backup":
        say(backupPlatform(p));
        return 0;
      case "compare":
        emit(p.present() ? p.compare() : { present: false });
        return 0;
      case "apply": {
        const choice = picked(v.choice);
        if (v.modules !== void 0) throw new Refusal("apply --platform takes no --modules: the set is one per person, chosen by `apply` (Claude) and recorded in setup.json");
        const roots = answers(p, v["writable-root"] ?? []);
        if (!p.present()) {
          emit({ present: false });
          return 0;
        }
        return applying("file", () => applyPlatform(p, choice, names(v.keep), roots));
      }
      case "remove":
        emit(removePlatform(p));
        return 0;
      case "settings":
        if (!p.settings) throw new Refusal(`settings --platform: ${p.name} has no counterpart`);
        return report(p.settings());
      case "drop-old":
        emit(dropOld(p, split(v.sections ?? "")));
        return 0;
      case "hooks":
        return report(platformHooks(p, v.remove ?? false));
    }
  switch (mode) {
    case "drop-old":
    case "hooks":
      throw new UsageError(`${mode} needs --platform antigravity or codex`);
    case "backup":
      say(backupConfig(cfg, ["CLAUDE.md", "settings.json"]));
      break;
    case "restore": {
      if (!arg) throw new UsageError("restore needs the backup dir");
      const m = readManifest(arg);
      emit(m.kind === "links" ? restoreLinks(arg, m) : restore(arg, m));
      break;
    }
    case "compare":
      emit(compare(cfg));
      break;
    case "apply": {
      const choice = picked(v.choice);
      return applying("rules link", () => applyClaude(cfg, choice, names(v.modules), names(v.keep)));
    }
    case "remove":
      emit({ rules_link: unlink(cfg, "rules"), personal_link: unlink(cfg, "personal"), settings: revertSettings(cfg) });
      break;
    case "settings":
      emit(mergeSettings(cfg, split(v.keys ?? ""), split(v.take ?? "")));
      break;
    case "sync":
      emit(
        syncRules((delivered) => {
          const overrides = syncPlatform(setup2, delivered);
          syncPlatform(setup, delivered);
          return overrides;
        })
      );
      break;
    case "own-rules":
      if (arg === "apply") {
        const { answers: file, write = false } = v;
        if (!file) throw new UsageError("own-rules apply needs --answers FILE");
        return applying("file", () => applyAnswers(file, write));
      }
      if (arg !== "scan") throw new UsageError("own-rules needs scan or apply");
      emit(scan());
      break;
    case "auto-compact":
      emit(autoCompact());
      break;
    case "links":
      return links(arg, v);
    case "memory":
      return memory(arg, platform, path6.resolve(v.project ?? "."), cfg, split(v.files ?? ""));
    case "language":
      if (arg !== void 0 && !isTag(arg.trim())) throw new UsageError('language takes a BCP-47 tag (en, zh-TW) or "" for none');
      return applying("file", () => language(arg?.trim()));
    case "t3":
      emit(recordT3(yesNo("t3", arg)));
      break;
    case "antigravity":
      return applying("file", () => antigravity(yesNo("antigravity", arg, true)));
    case "answers":
      if (arg !== void 0) recordAnswers([arg, ...more]);
      emit(answersReport());
  }
  return 0;
}
function main(argv) {
  try {
    return run(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage: setup.mjs {${MODES.join(",")}} [path] [options]
setup.mjs: error: ${e.message}
`);
      return 2;
    }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`${NAME}: ${e.message}
`);
    return 1;
  }
}

// plugins/agent-pm-kit/tools/setup.mjs
process.exitCode = main(process.argv.slice(2));
//# sourceMappingURL=setup.mjs.map
