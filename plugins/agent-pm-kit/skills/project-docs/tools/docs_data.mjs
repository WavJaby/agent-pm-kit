#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Regenerates markdown tables from the data files they cite.
// Default: dry-run
import { main } from "../../../lib/project-docs/data.ts";

process.exitCode = await main(process.argv.slice(2));
