#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json): the code is lib/session-note.ts.
import { main } from "../lib/session-note.ts";
import { platformOf } from "../lib/platform/index.ts";

main(import.meta.url, platformOf(process.argv));
