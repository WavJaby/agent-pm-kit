#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Runs every platform's quota sampler that is due: the scheduled sample job.
// Default: dry-run
import { main } from "../../../lib/quota/sample.ts";

process.exitCode = await main(process.argv.slice(2));
