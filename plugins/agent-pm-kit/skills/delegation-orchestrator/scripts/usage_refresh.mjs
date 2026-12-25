#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Current 5h / 7d quota use of a Claude account, printed and logged.
// Default: mutating
import { run } from "../../../lib/quota/sample-claude.ts";

process.exitCode = await run(process.argv.slice(2));
