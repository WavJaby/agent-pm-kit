import {
  Layout
} from "./chunk-7VKFXJSH.mjs";
import {
  build,
  headings,
  judge,
  judgeData,
  lfText,
  linesOf,
  lookup,
  newestFirst,
  short,
  splitId
} from "./chunk-7Z2Y7XLG.mjs";
import {
  Refusal,
  requireRoot
} from "./chunk-CPVQB5ZM.mjs";

// plugins/agent-pm-kit/lib/project-docs/around.ts
import fs from "node:fs";
import path from "node:path";
function edgesOf(g, id) {
  const n = g.nodes.get(id);
  const out = n.type === "section" ? g.out(n.doc).filter((e) => n.line <= (e.line ?? 0) && (e.line ?? 0) <= n.end) : g.out(id);
  return { out: out.filter((e) => e.type !== "parent"), in: g.in(id).filter((e) => e.type !== "parent") };
}
var isStatus = (g, s, start) => s.edge.type === "cites" && s.here === start && !g.is(s.edge.to, "request");
function walk(g, start, depth) {
  const steps = [], visited = /* @__PURE__ */ new Set([start]);
  let frontier = [start];
  for (let hop = 1; hop <= depth; hop++) {
    const next = [];
    for (const here of frontier) {
      const ends = edgesOf(g, here);
      for (const out of [true, false]) {
        for (const edge of out ? ends.out : ends.in) {
          if (edge.type === "folded") continue;
          const step = { hop, here, out, edge, other: out ? edge.to : edge.from };
          steps.push(step);
          if (visited.has(step.other) || isStatus(g, step, start)) continue;
          visited.add(step.other);
          next.push(step.other);
        }
      }
    }
    frontier = next;
  }
  return steps;
}
var READ_MAX = 150;
var lineOf = (file, a, b) => `read: Read ${file} offset=${a} limit=${b - a + 1}`;
function readsOf(file, a, b) {
  if (b - a < READ_MAX) return [lineOf(file, a, b)];
  const parts = Array.from({ length: Math.ceil((b - a + 1) / READ_MAX) }, (_, i) => a + i * READ_MAX);
  return [`read: in parts of <= ${READ_MAX} lines`, ...parts.map((s) => lineOf(file, s, Math.min(s + READ_MAX - 1, b)))];
}
function budgeted(spans) {
  const out = [];
  let used = 0;
  for (const [i, { file, line, end, label }] of spans.entries()) {
    used += end - line + 1;
    if (i && used > READ_MAX)
      return [
        ...out,
        `+${spans.length - i} more: ${spans.slice(i).map((s) => s.label).join(", ")}`
      ];
    const [first, ...rest] = readsOf(file, line, end);
    out.push(`${first}  L${line}-${end} ${label}`, ...rest);
  }
  return out;
}
function docSpans(g, id) {
  const file = `docs/${id}`, sections = g.ofType("section").filter((n) => n.doc === id).sort((a, b) => a.line - b.line);
  if (!sections.length) {
    const lines = linesOf(g.texts.get(id));
    return headings(lines).filter((h) => h.level === 2).map((h) => ({ file, line: h.line, end: h.end, label: lines[h.line - 1].replace(/^#+/, "").trim() }));
  }
  let covered = 0;
  return sections.flatMap((n) => {
    if (n.line <= covered) return [];
    covered = n.end;
    return [{ file, line: n.line, end: n.end, label: splitId(n.id)[1] }];
  });
}
async function requestSpans(g, id) {
  const spans = /* @__PURE__ */ new Map();
  for (const { type, from } of g.in(id)) {
    const n = g.nodes.get(from);
    if (type !== "cites" || n.type !== "section" || spans.has(from)) continue;
    spans.set(from, { file: `docs/${n.doc}`, line: n.line, end: n.end, label: short(g, from) });
    for (const { type: cites, to } of edgesOf(g, from).out) {
      const [file, symbol] = splitId(to), span = cites === "cites" && symbol && g.is(to, "code") && !spans.has(to) ? await g.symbols.span(file, symbol) : null;
      if (span) spans.set(to, { file, line: span[0], end: span[1], label: short(g, to) });
    }
  }
  return [...spans.values()];
}
var lastDot = (key) => {
  const i = key.lastIndexOf(".");
  return [key.slice(0, Math.max(i, 0)), key.slice(i + 1)];
};
var byLine = ([, a], [, b]) => a.line - b.line;
function callees(src, table, key) {
  const sym = table.get(key), own = (k) => k.startsWith(`${key}.`);
  const named = new Set(
    src.slice(sym.line - 1, sym.end).join("\n").match(/(?<![\p{L}\p{N}_])[A-Za-z_][\p{L}\p{N}_]*/gu)
  );
  for (const k of table.keys()) if (own(k)) named.delete(lastDot(k)[1]);
  return [...table].filter(([k, s]) => k !== key && !own(k) && s.kind !== "attribute" && named.has(lastDot(k)[1])).sort(byLine);
}
async function symbolLines(g, id) {
  const [file, key] = splitId(id), table = await g.symbols.table(file), sym = table.get(key), src = linesOf(lfText(path.join(g.code, file)));
  const reads = sym.kind === "class" && sym.end - sym.line >= READ_MAX ? [...table].filter(([k]) => lastDot(k)[0] === key).sort(byLine).map(([k, s]) => `${lineOf(file, s.line, s.end)}  L${s.line}-${s.end} ${k}`) : readsOf(file, sym.line, sym.end);
  const called = callees(src, table, key);
  if (!called.length) return reads;
  const room = READ_MAX - reads.length - 1, shown = called.length <= room ? called : called.slice(0, Math.max(room - 1, 0)), rest = called.slice(shown.length);
  return [
    ...reads,
    "calls (same file):",
    ...shown.map(([, s]) => {
      const last = s.bodyLine ? s.bodyLine - 1 : s.end, doc = s.doc?.value.trim().split("\n")[0];
      return `  L${s.line}-${last} ${src.slice(s.line - 1, last).map((l) => l.trim()).join(" ")}${doc ? ` -- ${doc}` : ""}`;
    }),
    ...rest.length ? [`+${rest.length} more callees: ${rest.map(([k]) => k).join(", ")}`] : []
  ];
}
async function intakeLines(g, n) {
  if (n.type === "section") return readsOf(`docs/${n.doc}`, n.line, n.end);
  if (n.type === "doc") return budgeted(docSpans(g, n.id));
  if (n.type === "request") return budgeted(await requestSpans(g, n.id));
  if (n.end !== void 0) return symbolLines(g, n.id);
  if (!n.lines) return [];
  if (n.lines <= READ_MAX) return [`read: Read ${n.id}`];
  return budgeted((await g.symbols.outline(n.id)).filter(([k]) => !k.includes(".")).map(([k, s]) => ({ file: n.id, line: s.line, end: s.end, label: k })));
}
var day = (ts) => typeof ts === "string" ? ts.slice(0, 10) : "";
async function readStoredMessages(keys) {
  const out = /* @__PURE__ */ new Map();
  if (!keys.length) return out;
  const { storedText, TranscriptError } = await import("./transcripts-scan-F32GQFCW.mjs");
  let found;
  try {
    found = await storedText(keys);
  } catch (e) {
    if (e instanceof TranscriptError || e.code !== void 0) {
      for (const key of keys) out.set(key, { why: e.message, failed: true });
      return out;
    }
    throw e;
  }
  for (const key of keys) {
    const entry = found.get(key);
    if ("why" in entry) out.set(key, { why: entry.why });
    else if ("notice" in entry) out.set(key, { why: "automated notice" });
    else {
      const { text, quotes, answers } = entry.parts;
      out.set(key, {
        ts: typeof entry.ts === "string" ? entry.ts : null,
        typed: text ? text.split("\n") : [],
        quotes: (quotes ?? []).flatMap((q) => [q.text, q.comment].filter(Boolean).join(" -- ").split("\n")),
        answers: (answers ?? []).flatMap((a) => `${a.question} -> ${a.answer}${a.notes ? ` (notes: ${a.notes})` : ""}`.split("\n"))
      });
    }
  }
  return out;
}
async function messageLines(keys) {
  if (!keys.length) return [];
  const found = await readStoredMessages(keys);
  return keys.flatMap((key) => {
    const entry = found.get(key);
    if ("why" in entry) return [entry.failed ? `msg ${key}` : `msg ${key} (${entry.why})`];
    return [`msg ${key} ${day(entry.ts)}`.trimEnd(), ...entry.typed.map((l) => `  | ${l}`.trimEnd()), ...entry.quotes.map((l) => `  > ${l}`.trimEnd()), ...entry.answers.map((l) => `  ? ${l}`.trimEnd())];
  });
}
var DATED = ["doc", "section", "data"];
var dateOf = (n) => n && DATED.includes(n.type) ? n.date ?? "undated" : "";
var sizeOf = (n) => n.end !== void 0 ? `L${n.line}-${n.end}` : n.bytes !== void 0 ? `${(n.bytes / 1024).toFixed(1)}KB ${n.lines}L` : n.lines !== void 0 ? `${n.lines}L` : "";
function stateTail({ state, detail: d = {} }) {
  const tail = state === "GONE" ? d.sha ? `deleted ${d.sha}` : "" : state === "MOVED" ? `-> ${d.new} ${d.sha}` : state === "CHANGED" ? `since ${d.since.slice(0, 10)}` : d.reason ?? "";
  return tail && ` ${tail}`;
}
async function nodeLines(g, layout, n, depth) {
  const parentOf = (id) => g.out(id).findLast((e) => e.type === "parent")?.to;
  const chain = [n.id];
  for (let up = parentOf(n.id); up !== void 0 && !chain.includes(up); up = parentOf(up)) chain.push(up);
  const children = g.in(n.id).filter((e) => e.type === "parent").map((e) => e.from).sort();
  const legacy = await layout.legacy([...chain, ...children].map((id) => splitId(id)[0]));
  const s = (id) => short(g, id), mark = (id) => {
    const why = legacy.get(splitId(id)[0]);
    return why === void 0 ? "" : ` legacy (${why})`;
  };
  const out = [
    `${["node", s(n.id), n.kind ?? (n.type === "doc" ? "" : n.type), n.status, sizeOf(n), dateOf(n)].filter(Boolean).join(" ")}${n.one_line ? ` -- ${n.one_line}` : ""}${mark(n.id)}`,
    ...n.type === "request" && n.title ? [`title ${JSON.stringify(n.title)}`] : [],
    // ahead of everything of open length: a reader that cuts the output still gets what was decided
    ...newestFirst(n.decisions ?? []).map((d) => `decision ${day(d.ts)} ${d.key} ${d.record}`),
    ...await intakeLines(g, n),
    ...chain.slice(1).map((id) => `up ${s(id)}${mark(id)}`),
    ...children.map((id) => `down ${s(id)}${mark(id)}`),
    ...(n.texts ?? []).map((t) => `text ${day(t.ts)} before: ${JSON.stringify(t.text)}`),
    ...await messageLines(n.msgs ?? []),
    ...n.into === void 0 ? [] : [typeof n.into === "string" ? `folded into ${s(n.into)}` : `split into ${n.into.map(s).join(",")}`],
    ...g.in(n.id).filter((e) => e.type === "folded").map((e) => `fold ${s(e.from)}`),
    ...n.closed_by === "archived" ? [`closed by archived: its \`at\` ${s(n.at)} is in an archived doc`] : []
  ];
  const printed = /* @__PURE__ */ new Set(), neighbours = [];
  for (const step of walk(g, n.id, depth)) {
    const { hop, here, edge: e, other } = step, status = isStatus(g, step, n.id), at = e.line ? ` L${e.line}` : "";
    const kind = `${e.type}${e.rel ? `:${e.rel}` : ""}`, way = step.out ? "out" : "in", key = status ? other : `${way} ${kind} ${other}`;
    if (printed.has(key) || !status && other === n.id) continue;
    printed.add(key);
    const target = g.nodes.get(status ? e.to : other), date = dateOf(target), line = status ? `${target.type} ${e.state ?? "?"} ${s(other)}${at}${stateTail(e)}` : `${hop} ${way} ${kind} ${s(other)}${at}${hop > 1 ? ` via ${s(here)}` : ""}`;
    neighbours.push({ hop, out: step.out, date: target?.date ?? "", line: date ? `${line} ${date}` : line });
  }
  neighbours.sort((a, b) => a.hop - b.hop || Number(b.out) - Number(a.out) || (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
  return [...out, ...neighbours.map((x) => x.line)];
}
async function block(g, layout, name, cwd, depth) {
  const [file, symbol] = splitId(name);
  let id = lookup(g, name, cwd);
  const uncited = id === null && Boolean(fs.statSync(path.join(g.code, file), { throwIfNoEntry: false })?.isFile());
  if (id === null && !uncited) return "no node (a doc path, doc#Section, or a cited code path)";
  if ((uncited || g.is(id, "code")) && symbol && !await g.symbols.span(file, symbol)) {
    const why = await g.symbols.lookup(file, symbol);
    if (await g.symbols.table(file) instanceof Map) return [`\`${name}\`: ${why}`, `outline ${file}:`, ...(await g.symbols.outline(file)).map(([k, s]) => `L${s.line}-${s.end} ${k}`)];
    if (uncited) return `no symbol span (${why ?? "no language backend for the file"})`;
  }
  if (uncited) id = g.codeNode(name).id;
  const n = g.nodes.get(id);
  if (n.type === "code") await g.measure(n);
  return nodeLines(g, layout, n, depth);
}
async function around(cwd, names, { depth = 1, bestEffort = false, codeRoot } = {}) {
  const g = build(requireRoot(cwd), codeRoot);
  const met = names.flatMap((name) => {
    const start = lookup(g, name, cwd);
    return start === null ? [] : walk(g, start, depth).filter((s) => s.edge.type === "cites").map((s) => ({ edge: s.edge, status: isStatus(g, s, start) }));
  });
  await Promise.all([
    // only what the blocks show
    judge(g, new Set(met.filter(({ edge }) => g.is(edge.to, "code")).map(({ edge }) => edge.from))),
    judgeData(
      g,
      met.filter(({ edge, status }) => status && g.is(edge.to, "data")).map(({ edge }) => edge)
    )
  ]);
  const blocks = [], layout = new Layout(g);
  for (const name of names) {
    const lines = await block(g, layout, name, cwd, depth);
    if (typeof lines === "string" && !bestEffort) throw new Refusal(`\`${name}\`: ${lines}`);
    blocks.push(typeof lines === "string" ? `error ${name}: ${lines}` : lines.join("\n"));
  }
  return blocks.join("\n\n");
}
async function intake(cwd, names) {
  try {
    return { text: await around(cwd, names, { bestEffort: true }) };
  } catch (e) {
    if (e instanceof Refusal) return { refused: e.message };
    throw e;
  }
}

export {
  readStoredMessages,
  around,
  intake
};
//# sourceMappingURL=chunk-YHTSS3GM.mjs.map
