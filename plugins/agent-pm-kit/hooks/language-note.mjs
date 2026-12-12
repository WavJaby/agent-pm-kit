#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json SessionStart + UserPromptSubmit): the code is lib/language-note.ts.
import { main } from "../lib/language-note.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
