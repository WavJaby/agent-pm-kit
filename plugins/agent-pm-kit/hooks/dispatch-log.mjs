// SPDX-License-Identifier: MIT
// Entry (hooks.json PreToolUse `pre-tool`, PostToolUse `post-tool`, UserPromptSubmit `prompt`, Stop `stop`): the code is lib/dispatch-log.ts.
import { main } from "../lib/dispatch-log.ts";
import { platformOf } from "../lib/platform/index.ts";

await main(platformOf(process.argv));
