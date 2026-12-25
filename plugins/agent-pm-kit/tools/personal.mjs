#!/usr/bin/env node
import "../chunks/chunk-JLRO7XXL.mjs";
import {
  setup
} from "../chunks/chunk-VPGFNQYZ.mjs";
import "../chunks/chunk-SWIKJ7MX.mjs";
import {
  owed,
  refuseOld
} from "../chunks/chunk-OXJ5XQT6.mjs";
import "../chunks/chunk-VLGYXELY.mjs";
import "../chunks/chunk-Y7BH2DLB.mjs";
import "../chunks/chunk-4WNXIOV4.mjs";
import "../chunks/chunk-ZR7IVQEX.mjs";
import {
  syncPlatform
} from "../chunks/chunk-HK35D4SH.mjs";
import {
  INDEX_HEAD,
  Refusal,
  byText,
  isFile,
  message,
  personalIndex,
  personalStore,
  present,
  readText,
  recordedModules,
  sharedDelivered,
  withRecordLock,
  writeIfChanged
} from "../chunks/chunk-EMJHFLCR.mjs";
import "../chunks/chunk-E4ME4FE5.mjs";
import "../chunks/chunk-LO4AW6KX.mjs";
import "../chunks/chunk-TVPWLB7Q.mjs";
import "../chunks/chunk-2RD2VYHF.mjs";
import "../chunks/chunk-SYH6ITXW.mjs";
import "../chunks/chunk-7AJ4MZHJ.mjs";
import "../chunks/chunk-BAMRVMWH.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import "../chunks/chunk-2QVKKKRZ.mjs";
import "../chunks/chunk-6RCMHGIC.mjs";
import "../chunks/chunk-MSMOFQSU.mjs";
import "../chunks/chunk-5IZVCS4I.mjs";
import "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/personal-tool.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var TYPES = ["user", "feedback", "tool", "reference"];
var NEEDS_WHY = ["feedback", "tool"];
var KEYS = ["name", "description", "type", "metadata"];
var MAX_ENTRIES = 100;
var MAX_BYTES = 12e3;
var SLUG = /^[a-z0-9][a-z0-9-]*$/;
var CONTINUATION = "<continuation line>";
var HELP = `usage: personal.mjs {check,sync,bound,import} [FILE --type T [--slug S]]

Personal memory store: validate entries, generate the index, import an entry, report the bound.

Store: <state>/personal/ (rule personal-memory.md): entries/<slug>.md, one fact each, frontmatter name (= slug = file name), description (one line), type (${TYPES.join(" | ")}); feedback and tool bodies hold \`Why:\` and \`How to apply:\`.
index/INDEX.md is generated only here: one line per entry \`<slug> [type] -- description\`, sorted by slug; never edited by hand.

  check   validates every entry -> JSON {entries, problems: [{file, problem}]}; exit 1 on a problem. Read-only
  sync    check, then the bound (at most ${MAX_ENTRIES} entries, INDEX.md at most ${MAX_BYTES} B), then writes INDEX.md when changed and regenerates each Codex AGENTS.override.md that setup wrote; a problem or a bound breach -> exit 1, nothing written. A store that is a git repo gets one commit of its changes
  import FILE --type T [--slug S]
          writes FILE (a Claude auto-memory file or any markdown with frontmatter) as entries/<slug>.md with type T, then syncs. Slug: --slug, else FILE's name field, else its stem. An existing entry is never overwritten, an invalid one never written (exit 1)
  bound   JSON {entries, bytes, max_entries, max_bytes, over}; read-only

Reads: <state>/personal/entries/*.md, <state>/setup.json (Codex rule set), every Codex home's AGENTS.md + AGENTS.override.md, <state>/rules
Default: mutating
`;
var UsageError = class extends Error {
};
var entriesDir = () => path.join(personalStore(), "entries");
var quote = (v) => v === void 0 ? "None" : `'${v}'`;
function unquote(v) {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  return v.length >= 2 && v.startsWith("'") && v.endsWith("'") ? v.slice(1, -1).replaceAll("''", "'") : v;
}
function frontmatter(raw) {
  const text = raw.replace(/\r\n?/g, "\n"), m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text), fm = /* @__PURE__ */ new Map();
  if (!m) return { fm, body: text };
  const add = (k, v) => {
    if (!fm.has(k)) fm.set(k, v);
  };
  for (const line of m[1].split("\n")) {
    const indented = /^\s/.test(line), kv = /^([^:]*):(.*)$/s.exec(line.trim());
    if (kv && (!indented || kv[1] === "type")) add(kv[1].trim(), unquote(kv[2].trim()));
    else if (!kv) add(CONTINUATION, line);
  }
  return { fm, body: m[2] };
}
function problemsOf(stem, text) {
  const { fm, body } = frontmatter(text), type = fm.get("type"), stray = [...fm.keys()].filter((k) => !KEYS.includes(k)).sort(byText);
  return [
    !SLUG.test(stem) && `file name ${quote(stem)} is no slug (a-z, 0-9, -)`,
    fm.get("name") !== stem && `name ${quote(fm.get("name"))} != file name ${quote(stem)}`,
    !fm.get("description") && "description missing or empty",
    !TYPES.includes(type ?? "") && `type ${quote(type)} not in ${TYPES.join("/")}`,
    stray.length > 0 && `unknown frontmatter keys [${stray.map(quote).join(", ")}] (a description over two lines?)`,
    !body.trim() && "empty body",
    NEEDS_WHY.includes(type ?? "") && !(body.includes("Why:") && body.includes("How to apply:")) && `type ${type} needs Why: and How to apply: lines`
  ].filter((p) => p !== false);
}
function load() {
  const dir = entriesDir(), rows = [], problems = [];
  for (const n of present(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort(byText) : []) {
    const file = path.join(dir, n), slug = n.slice(0, -3);
    let text;
    try {
      text = readText(file);
    } catch (e) {
      problems.push({ file, problem: `unreadable: ${message(e)}` });
      continue;
    }
    const bad = problemsOf(slug, text);
    problems.push(...bad.map((problem) => ({ file, problem })));
    if (bad.length) continue;
    const { fm } = frontmatter(text);
    rows.push({ slug, type: fm.get("type"), description: fm.get("description") });
  }
  return { rows, problems };
}
var indexText = (rows) => INDEX_HEAD + rows.map((r) => `${r.slug} [${r.type}] -- ${r.description}
`).join("");
function bound(rows) {
  const bytes = Buffer.byteLength(indexText(rows));
  return { entries: rows.length, bytes, max_entries: MAX_ENTRIES, max_bytes: MAX_BYTES, over: rows.length > MAX_ENTRIES || bytes > MAX_BYTES };
}
function commit(subject) {
  const store = personalStore();
  if (!present(path.join(store, ".git"))) return false;
  const git = (...args) => {
    const r = spawnSync("git", ["-C", store, ...args], { encoding: "utf8", windowsHide: true });
    if (r.status === 0 || r.status === 1 && args[0] === "diff") return r.status;
    throw new Refusal(`git ${args.includes("commit") ? "commit" : args[0]} in ${store} failed: ${r.error?.message ?? r.stderr.trim()}`);
  };
  git("add", "-A");
  if (git("diff", "--cached", "--quiet") === 0) return false;
  git("-c", "user.name=personal.mjs", "-c", "user.email=personal@localhost", "commit", "-q", "-m", subject);
  return true;
}
function sync(subject = "sync") {
  return withRecordLock(() => {
    const { rows, problems } = load(), b = bound(rows), out = { problems, bound: b, written: [] };
    if (problems.length || b.over) return { ok: false, out };
    if (writeIfChanged(personalIndex(), indexText(rows))) out.written.push(personalIndex());
    out.written.push(...syncPlatform(setup, sharedDelivered(recordedModules())));
    return { ok: true, out: { ...out, committed: commit(subject) } };
  });
}
function importEntry(src, type, slugArg) {
  if (!isFile(src)) throw new Refusal(`${src}: no such file`);
  const { fm, body } = frontmatter(readText(src)), slug = slugArg || fm.get("name") || path.parse(src).name, dst = path.join(entriesDir(), `${slug}.md`);
  if (present(dst)) return { ok: false, out: { error: `${dst} exists: never overwritten; update it by hand, then sync` } };
  const text = `---
name: ${slug}
description: ${fm.get("description") ?? ""}
type: ${type}
---

${body.trim()}
`, problems = problemsOf(slug, text);
  if (problems.length) return { ok: false, out: { error: `invalid entry ${slug}, not written`, problems } };
  writeIfChanged(dst, text);
  const { ok, out } = sync(`import ${slug}`);
  if (ok) return { ok, out: { imported: dst, ...out } };
  fs.unlinkSync(dst);
  return { ok, out: { error: "sync refused, entry removed again", ...out } };
}
function refuseOldLayout() {
  const why = refuseOld(owed(null, { scope: "global" }), null);
  if (why) throw new Refusal(why);
}
function check() {
  const { rows, problems } = load();
  return { ok: !problems.length, out: { entries: rows.length, problems } };
}
function run(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { type: { type: "string" }, slug: { type: "string" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
  } catch (e) {
    throw new UsageError(message(e));
  }
  const {
    values: v,
    positionals: [cmd, file, ...more]
  } = parsed;
  if (v.help || cmd === void 0) {
    process.stdout.write(HELP);
    return v.help ? 0 : 2;
  }
  let done;
  if (cmd === "import") {
    if (file === void 0 || more.length) throw new UsageError("import takes one FILE");
    if (!v.type || !TYPES.includes(v.type)) throw new UsageError(`import needs --type ${TYPES.join(" | ")}`);
    refuseOldLayout();
    done = importEntry(file, v.type, v.slug);
  } else {
    if (file !== void 0 || v.type !== void 0 || v.slug !== void 0) throw new UsageError(`${cmd} takes no arguments`);
    switch (cmd) {
      case "check":
        done = check();
        break;
      case "bound":
        done = { ok: true, out: bound(load().rows) };
        break;
      case "sync":
        refuseOldLayout();
        done = sync();
        break;
      default:
        throw new UsageError(`unknown command ${cmd}`);
    }
  }
  process.stdout.write(`${JSON.stringify(done.out, null, 1)}
`);
  return done.ok ? 0 : 1;
}
function main(argv) {
  try {
    return run(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage: personal.mjs {check,sync,bound,import}
personal.mjs: error: ${e.message}
`);
      return 2;
    }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`personal.mjs: ${e.message}
`);
    return 1;
  }
}

// plugins/agent-pm-kit/tools/personal.mjs
process.exitCode = main(process.argv.slice(2));
//# sourceMappingURL=personal.mjs.map
