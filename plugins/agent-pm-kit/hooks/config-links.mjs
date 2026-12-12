#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json session-start | stop, launcher `config-links` = relink): the code is lib/config-links.ts.
import { main } from "../lib/config-links.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
