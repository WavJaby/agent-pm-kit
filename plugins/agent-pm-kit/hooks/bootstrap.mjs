#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry: one handler on its own, for sessions that loaded a hooks.json naming this file and `schedule.mjs install`. The code is lib/bootstrap.ts.
import { single } from "../lib/hook-run.ts";
import { platformOf } from "../lib/platform/index.ts";

await single("bootstrap", platformOf(process.argv), process.argv.slice(2));
