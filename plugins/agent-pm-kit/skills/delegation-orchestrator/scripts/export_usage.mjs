#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Writes this machine's Claude usage records as tar.gz on stdout.
// Default: read-only
import { main } from "../../../lib/export-usage.ts";

process.exitCode = await main(process.argv.slice(2));
