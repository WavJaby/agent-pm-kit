#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry: launcher `config-links` = relink; else one handler on its own, for sessions that loaded a hooks.json naming this file. The code is lib/config-links.ts.
import { relinkCommand } from "../lib/config-links.ts";
import { single } from "../lib/hook-run.ts";
import { platformOf } from "../lib/platform/index.ts";

if (process.argv[2] === "relink") relinkCommand();
else await single("config-links", platformOf(process.argv), process.argv.slice(2));
