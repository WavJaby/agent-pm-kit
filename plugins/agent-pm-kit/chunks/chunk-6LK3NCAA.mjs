import {
  HANDLERS,
  HOOKS,
  runHandler
} from "./chunk-YUREAUFR.mjs";
import {
  runInWorker
} from "./chunk-GZP7XJ4N.mjs";
import {
  callEvent,
  platformAdapter,
  platformOf,
  platformTools,
  readHookStdin
} from "./chunk-2TJH4FP6.mjs";
import {
  hookError,
  setHookCwd
} from "./chunk-4NKKRRMP.mjs";

// plugins/agent-pm-kit/lib/hook-run.ts
var TOOL_EVENTS = /* @__PURE__ */ new Set(["PreToolUse", "PostToolUse"]);
function translateToolMatcher(matcher, targetTools, sourceTools = platformTools("claude")) {
  const nameToKind = /* @__PURE__ */ new Map();
  for (const [kind, names] of Object.entries(sourceTools)) {
    for (const name of names) nameToKind.set(name, kind);
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const token of matcher.split("|")) {
    const kind = nameToKind.get(token);
    if (!kind) continue;
    for (const target of targetTools[kind]) {
      if (!seen.has(target)) {
        seen.add(target);
        out.push(target);
      }
    }
  }
  return out;
}
function isEditOnlyMatcher(matcher, sourceTools = platformTools("claude")) {
  if (!matcher) return false;
  const nameToKind = /* @__PURE__ */ new Map();
  for (const [kind, names] of Object.entries(sourceTools)) {
    for (const name of names) nameToKind.set(name, kind);
  }
  const tokens = matcher.split("|").filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => nameToKind.get(t) === "edit");
}
function eventGroups(event, moveEditToPost) {
  const own = HOOKS[event];
  if (!moveEditToPost) return [...own];
  if (event === "PreToolUse") return own.filter((g) => !isEditOnlyMatcher(g.matcher));
  if (event === "PostToolUse") return [...own, ...HOOKS.PreToolUse.filter((g) => isEditOnlyMatcher(g.matcher))];
  return [...own];
}
function matchesGroup(event, group, ev, payload, targetTools) {
  if (!group.matcher) return true;
  if (TOOL_EVENTS.has(event)) {
    const translated = translateToolMatcher(group.matcher, targetTools);
    return translated.length > 0 && ev.tool?.name != null && translated.includes(ev.tool.name);
  }
  if (event === "SessionStart") {
    return ev.source != null && new RegExp(`^(?:${group.matcher})$`).test(ev.source);
  }
  if (event === "PreCompact") {
    const trigger = typeof payload.trigger === "string" ? payload.trigger : ev.source;
    return trigger == null || new RegExp(`^(?:${group.matcher})$`).test(trigger);
  }
  if (event === "SubagentStart" || event === "SubagentStop") {
    return ev.subagent?.type != null && new RegExp(`^(?:${group.matcher})$`).test(ev.subagent.type);
  }
  return true;
}
function selectEntries(mapped, rawPayload, rawStdin, adapter, only) {
  const selected = [];
  const seen = /* @__PURE__ */ new Set();
  for (const step of mapped) {
    const stdin = step.payload === rawPayload ? rawStdin : JSON.stringify(step.payload);
    const ev = adapter.readEvent(stdin);
    for (const group of eventGroups(step.event, Boolean(adapter.editHooksAtPostToolUse))) {
      if (!matchesGroup(step.event, group, ev, step.payload, adapter.tools)) continue;
      for (const entry of group.hooks) {
        if (adapter.capsJoinedText && (only === void 0 ? entry.alone : entry.name !== only)) continue;
        const key = JSON.stringify([entry.name, ...entry.args]);
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ ...entry, stdin });
      }
    }
  }
  return selected;
}
var labelOf = (e) => [e.name, ...e.args].join(" ");
var startHandler = async (entry, platform) => {
  const call = { platform, stdin: entry.stdin, args: entry.args };
  const handler = HANDLERS[entry.name];
  if (!await handler.blocks?.(callEvent(call), call.args)) return runHandler(entry.name, call);
  const r = await runInWorker("lib/hook-handlers.ts", "runHandler", [entry.name, call], entry.timeoutS * 1e3);
  if (r.ok) return r.value;
  throw new Error(r.failure === "timeout" ? timedOut(entry) : r.error);
};
var timedOut = (e) => `timed out after ${e.timeoutS}s`;
function runEntry(entry, platform, start = startHandler) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (out, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== void 0) hookError("hook-run", new Error(`${labelOf(entry)}: ${error}`));
      resolve(out);
    };
    const timer = setTimeout(() => finish("", timedOut(entry)), entry.timeoutS * 1e3);
    Promise.resolve().then(() => start(entry, platform)).then(
      (out) => finish(out),
      (e) => finish("", String(e?.message ?? e))
    );
  });
}
async function runEntries(entries, platform, final, start) {
  const results = await Promise.all(entries.map((e) => runEntry(e, platform, start)));
  const outs = results.map((r) => typeof r === "string" ? r : r.out);
  return {
    out: platformAdapter(platform).merge(outs, final.event, final.payload),
    delivered: () => {
      for (const r of results) if (typeof r !== "string") r.delivered();
    }
  };
}
function finishProcess(out, delivered) {
  const end = () => {
    delivered();
    process.exit(0);
  };
  if (out) process.stdout.write(out, end);
  else end();
}
function parsePayloadObject(stdin) {
  const parsed = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for hook input");
  }
  return parsed;
}
async function main(platform, argv = []) {
  setHookCwd(void 0);
  try {
    const [platformEvent, only] = argv;
    if (!platformEvent) throw new Error("missing hook event");
    const adapter = platformAdapter(platform);
    const rawStdin = readHookStdin();
    const rawPayload = parsePayloadObject(rawStdin);
    if (typeof rawPayload.cwd === "string" && rawPayload.cwd) setHookCwd(rawPayload.cwd);
    const mapped = adapter.eventOf(platformEvent, rawPayload);
    if (mapped === null) throw new Error(`unknown hook event ${platformEvent}`);
    if (mapped.length === 0) return;
    const entries = selectEntries(mapped, rawPayload, rawStdin, adapter, only);
    if (entries.length === 0) return;
    const { out, delivered } = await runEntries(entries, platform, mapped[mapped.length - 1]);
    finishProcess(out, delivered);
  } catch (e) {
    hookError("hook-run", e);
  }
}
async function single(name, argv) {
  try {
    const r = await runHandler(name, { platform: platformOf(argv), stdin: readHookStdin(), args: argv.slice(2) });
    if (typeof r === "string") process.stdout.write(r);
    else process.stdout.write(r.out, r.delivered);
  } catch (e) {
    hookError(name, e);
  }
}

export {
  main,
  single
};
//# sourceMappingURL=chunk-6LK3NCAA.mjs.map
