// SPDX-License-Identifier: MIT
import type { HookEventName } from "./types.ts";

/**
 * Join handler outputs, in handler order, into one output for `event` in the JSON form Claude Code and Codex share: contexts joined, any block blocks and any deny denies (reasons joined), notices joined.
 * Merged hookSpecificOutput always carries `event` (deferred SessionStart entries at first UserPromptSubmit emit hookEventName: UserPromptSubmit).
 */
export function merge(outputs: string[], event: HookEventName, _payload?: Record<string, unknown>): string {
  let blocked = false;
  const reasons: string[] = [];
  const denials: string[] = [];
  const notices: string[] = [];
  const contexts: string[] = [];
  const texts: string[] = [];
  let hasJson = false;

  for (const raw of outputs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      texts.push(trimmed);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      texts.push(trimmed);
      continue;
    }
    const o = parsed as Record<string, unknown>;
    let used = false;
    if (o.decision === "block") {
      blocked = true;
      used = true;
      if (typeof o.reason === "string" && o.reason) reasons.push(o.reason);
    }
    if (typeof o.systemMessage === "string" && o.systemMessage) {
      notices.push(o.systemMessage);
      used = true;
    }
    const hso = o.hookSpecificOutput;
    if (hso !== null && typeof hso === "object" && !Array.isArray(hso)) {
      const { additionalContext: ctx, permissionDecision, permissionDecisionReason: why } = hso as Record<string, unknown>;
      if (permissionDecision === "deny" && typeof why === "string" && why) {
        denials.push(why);
        used = true;
      }
      if (typeof ctx === "string" && ctx) {
        contexts.push(ctx);
        used = true;
      }
    }
    if (used) hasJson = true;
  }

  if (!hasJson) return texts.join("\n\n");
  if (texts.length > 0) contexts.push(...texts);
  const out: Record<string, unknown> = {};
  if (blocked) {
    out.decision = "block";
    out.reason = reasons.join("\n\n");
  }
  if (notices.length > 0) out.systemMessage = notices.join("\n");
  if (contexts.length > 0 || denials.length > 0) {
    out.hookSpecificOutput = {
      hookEventName: event,
      ...(denials.length > 0 ? { permissionDecision: "deny", permissionDecisionReason: denials.join("\n\n") } : {}),
      ...(contexts.length > 0 ? { additionalContext: contexts.join("\n\n") } : {}),
    };
  }
  return JSON.stringify(out);
}
