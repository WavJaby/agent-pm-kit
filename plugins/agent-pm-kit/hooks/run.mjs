#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json, launch.mjs hook): `run.mjs <Event> [<entry>] --platform <name>`. The code is lib/hook-run.ts.
// Default: mutating
import { main } from "../lib/hook-run.ts";
import { platformOf } from "../lib/platform/index.ts";

await main(platformOf(process.argv), process.argv.slice(2));
