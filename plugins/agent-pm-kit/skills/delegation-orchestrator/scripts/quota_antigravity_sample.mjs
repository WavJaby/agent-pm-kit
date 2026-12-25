#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Appends Antigravity quota readings to the usage log, one row per bucket.
// Default: dry-run
import { run } from "../../../lib/quota/sample-antigravity.ts";

process.exitCode = await run(process.argv.slice(2));
