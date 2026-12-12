// SPDX-License-Identifier: MIT
// Plugin userConfig values as hook processes see them: CLAUDE_PLUGIN_OPTION_<KEY>, absent when the user set nothing (probe P1, state-s2.md).
const BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** reply_language as a BCP-47 tag; "" when unset, empty or malformed (the value is injected into prompts: no free text). */
export function replyLanguage(env: NodeJS.ProcessEnv = process.env): string {
  const v = (env.CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE ?? "").trim();
  return BCP47.test(v) ? v : "";
}
