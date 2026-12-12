// SPDX-License-Identifier: MIT
// Entry (hooks.json, UserPromptSubmit + PostToolUse): `node pace.mjs prompt|tool`. The code is lib/pace.ts.
import { main } from "../lib/pace.ts";
import { platformOf } from "../lib/platform/index.ts";

await main(platformOf(process.argv));
