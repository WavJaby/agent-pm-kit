#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Starts a worker on another platform's command line, answers or continues it.
// Default: read-only
import { main } from "../../../lib/worker-run.ts";

await main(process.argv.slice(2));
