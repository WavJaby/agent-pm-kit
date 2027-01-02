// SPDX-License-Identifier: MIT
// platform -> its ContextReader. Apart from index.ts: every hook loads that, and the Claude reader pulls in the account and quota modules, which import index.ts themselves.
import { antigravityContext } from "./antigravity-context.ts";
import { claudeContext } from "./claude-context.ts";
import { codexContext } from "./codex-context.ts";
import { grokContext } from "./grok-context.ts";
import type { ContextReader, PlatformName } from "./types.ts";

export const contextReaders: Readonly<Record<PlatformName, ContextReader>> = { claude: claudeContext, codex: codexContext, antigravity: antigravityContext, grok: grokContext };
