#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (launch.mjs hook): the code is lib/hook-run.ts.
// Default: mutating
import { main } from "../lib/hook-run.ts";
import { platformOf } from "../lib/platform/index.ts";

await main(platformOf(process.argv), process.argv.slice(2));
