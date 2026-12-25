#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Shows and changes per-skill config and per-budget quota overrides.
// Default: mutating
import { main } from "../lib/config-tool.ts";

process.exitCode = main(process.argv.slice(2));
