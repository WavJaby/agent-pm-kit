// SPDX-License-Identifier: MIT
// Plugin userConfig values as hook processes see them (probe P1, state-s2.md).
import { platformAdapter } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

const BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** reply_language as a BCP-47 tag; "" when unset, empty or malformed (the value is injected into prompts: no free text). */
export function replyLanguage(env: NodeJS.ProcessEnv = process.env, platform: PlatformName = "claude"): string {
  const v = (platformAdapter(platform).replyLanguageOption(env) ?? "").trim();
  return BCP47.test(v) ? v : "";
}
