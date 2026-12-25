#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Setup steps of the rule set, settings and hooks.
// Default: mutating
import { main } from "../lib/setup-tool.ts";

process.exitCode = main(process.argv.slice(2));
