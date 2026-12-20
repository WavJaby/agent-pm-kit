#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json): the code is lib/state-note.ts.
import { main } from "../lib/state-note.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
