#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json SessionStart): the code is lib/project-rules.ts.
import { hook } from "../lib/project-rules.ts";
import { platformOf } from "../lib/platform/index.ts";

hook(platformOf(process.argv));
