#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json): the code is lib/intake.ts.
import { main } from "../lib/intake.ts";
import { platformOf } from "../lib/platform/index.ts";

await main(import.meta.url, platformOf(process.argv));
