#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json PreToolUse Edit/Write and PostToolUse Read): the code is notes-context-core.ts.
import { main } from "./notes-context-core.ts";
import { platformOf } from "../../../lib/platform/index.ts";

main(platformOf(process.argv));
