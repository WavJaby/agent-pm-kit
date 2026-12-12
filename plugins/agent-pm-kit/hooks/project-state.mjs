#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json): the code is lib/project-state.ts.
import { main } from "../lib/project-state.ts";
import { platformOf } from "../lib/platform/index.ts";

main(import.meta.url, platformOf(process.argv));
