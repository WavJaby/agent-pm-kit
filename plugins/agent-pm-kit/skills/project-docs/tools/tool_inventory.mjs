#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The runnable-tool inventory, derived instead of maintained.
// Default: read-only
import { main } from "../../../lib/project-docs/inventory.ts";

process.exitCode = await main(process.argv.slice(2));
