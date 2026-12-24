#!/usr/bin/env node
import {
  hookError
} from "../chunks/chunk-7VRE7NCW.mjs";
import {
  pluginRoot
} from "../chunks/chunk-A2FJXY6R.mjs";
import {
  dispatchedPlatform,
  platformOf,
  platformTools,
  readHookStdin
} from "../chunks/chunk-J7JXZZPH.mjs";

// plugins/agent-pm-kit/lib/hook-run.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var ROOT_TOKEN = "${CLAUDE_PLUGIN_ROOT}/";
var TOOL_EVENTS = /* @__PURE__ */ new Set(["PreToolUse", "PostToolUse"]);
function loadHooksConfig(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8"));
}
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
function eventGroups(config, event, moveEditToPost) {
  const own = config.hooks[event] ?? [];
  if (!moveEditToPost) return [...own];
  if (event === "PreToolUse") return own.filter((g) => !isEditOnlyMatcher(g.matcher));
  if (event === "PostToolUse") return [...own, ...(config.hooks.PreToolUse ?? []).filter((g) => isEditOnlyMatcher(g.matcher))];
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
function materializeEntry(entry, platform, root, stdin) {
  const command = entry.command === "node" ? process.execPath : entry.command;
  const args = entry.args.map((arg) => arg.startsWith(ROOT_TOKEN) ? path.join(root, arg.slice(ROOT_TOKEN.length)) : arg);
  const flag = args.indexOf("--platform");
  if (flag >= 0 && flag + 1 < args.length) args[flag + 1] = platform;
  else args.push("--platform", platform);
  const timeoutMs = typeof entry.timeout === "number" && entry.timeout > 0 ? entry.timeout * 1e3 : void 0;
  return {
    key: JSON.stringify([command, ...args]),
    label: path.basename(args[0] ?? command),
    command,
    args,
    stdin,
    timeoutMs
  };
}
function selectMappedEntries(config, mapped, rawPayload, rawStdin, adapter, platform, root) {
  const selected = [];
  const seen = /* @__PURE__ */ new Set();
  const dedup = mapped.length > 1;
  const moveEditToPost = Boolean(adapter.editHooksAtPostToolUse);
  for (const step of mapped) {
    const stepStdin = step.payload === rawPayload ? rawStdin : JSON.stringify(step.payload);
    const evObj = adapter.readEvent(stepStdin);
    for (const group of eventGroups(config, step.event, moveEditToPost)) {
      if (!matchesGroup(step.event, group, evObj, step.payload, adapter.tools)) continue;
      for (const h of group.hooks) {
        const runnable = materializeEntry(h, platform, root, stepStdin);
        if (dedup && seen.has(runnable.key)) continue;
        seen.add(runnable.key);
        selected.push(runnable);
      }
    }
  }
  return selected;
}
function runEntry(entry) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timer;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      resolve(out);
    };
    const child = spawn(entry.command, entry.args, { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdin.on("error", () => {
    });
    if (entry.timeoutMs !== void 0) {
      timer = setTimeout(() => {
        if (settled) return;
        hookError("hook-run", new Error(`${entry.label} timed out after ${entry.timeoutMs / 1e3}s`));
        try {
          child.kill();
        } catch {
        }
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish("");
      }, entry.timeoutMs);
    }
    child.on("error", (err) => {
      hookError("hook-run", new Error(`${entry.label}: ${err.message}`));
      finish("");
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      if (stderr) process.stderr.write(stderr);
      if (code !== 0) {
        hookError("hook-run", new Error(`${entry.label} exited ${code ?? signal}`));
        finish("");
        return;
      }
      finish(stdout);
    });
    child.stdin.end(entry.stdin);
  });
}
function parsePayloadObject(stdin) {
  const parsed = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for hook input");
  }
  return parsed;
}
async function main(entryUrl, platform, argv = []) {
  try {
    const platformEvent = argv[0];
    if (!platformEvent) {
      hookError("hook-run", new Error("missing hook event"));
      return;
    }
    const adapter = dispatchedPlatform(platform);
    if (!adapter) {
      hookError("hook-run", new Error(`${platform} does not use the hook dispatcher`));
      return;
    }
    const rawStdin = readHookStdin();
    const rawPayload = parsePayloadObject(rawStdin);
    const mapped = adapter.eventOf(platformEvent, rawPayload);
    if (mapped === null) {
      hookError("hook-run", new Error(`unknown hook event ${platformEvent}`));
      return;
    }
    if (mapped.length === 0) return;
    const root = pluginRoot(entryUrl);
    const config = loadHooksConfig(root);
    const entries = selectMappedEntries(config, mapped, rawPayload, rawStdin, adapter, platform, root);
    if (entries.length === 0) return;
    const outputs = await Promise.all(entries.map(runEntry));
    const final = mapped[mapped.length - 1];
    const merged = adapter.merge(outputs, final.event, final.payload);
    if (merged) process.stdout.write(merged);
  } catch (e) {
    hookError("hook-run", e);
  }
}

// plugins/agent-pm-kit/hooks/run.mjs
await main(import.meta.url, platformOf(process.argv), process.argv.slice(2));
//# sourceMappingURL=run.mjs.map
