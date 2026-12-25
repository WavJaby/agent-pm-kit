#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Checks a quota report in a headless browser: every tab, script errors, blank charts.
// Default: read-only
import { main } from "../../../lib/quota/report/check.ts";

process.exitCode = await main(process.argv.slice(2));
