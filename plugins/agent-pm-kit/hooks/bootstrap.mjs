#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json SessionStart, schedule.py install): the code is lib/bootstrap.ts.
import { main } from "../lib/bootstrap.ts";
import { platformOf } from "../lib/platform/index.ts";

main(import.meta.url, platformOf(process.argv));
