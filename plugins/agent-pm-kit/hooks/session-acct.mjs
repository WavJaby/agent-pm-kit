#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json SessionStart): the code is lib/session-acct.ts.
import { main } from "../lib/session-acct.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
