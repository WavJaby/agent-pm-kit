#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry: `relink` (launcher config-links), else the config-links hook handler on its own.
// The handler form is for sessions that loaded a hooks.json naming this file. The code is lib/config-links.ts.
// Default: mutating
import { relinkCommand } from "../lib/config-links.ts";
import { single } from "../lib/hook-run.ts";

if (process.argv[2] === "relink") relinkCommand();
else await single("config-links", process.argv);
