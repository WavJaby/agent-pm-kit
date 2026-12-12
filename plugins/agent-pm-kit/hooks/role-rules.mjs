#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json SessionStart): the code is lib/role-rules.ts.
import { main } from "../lib/role-rules.ts";
import { platformOf } from "../lib/platform/index.ts";

main(import.meta.url, platformOf(process.argv));
