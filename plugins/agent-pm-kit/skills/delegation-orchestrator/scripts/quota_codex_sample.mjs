#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Appends one Codex quota reading to the usage log as a codex row.
// Default: dry-run
import { run } from "../../../lib/quota/sample-codex.ts";

process.exitCode = await run(process.argv.slice(2));
