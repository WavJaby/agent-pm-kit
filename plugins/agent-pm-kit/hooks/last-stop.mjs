#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json Stop): the code is lib/last-stop.ts.
import { main } from "../lib/last-stop.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
