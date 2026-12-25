#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Routing log: dispatch, report, outcome and consult rows, attempts, and the open-attempt audit.
// Default: mutating
import { main } from "../../../lib/routing/log.ts";

process.exitCode = await main(process.argv.slice(2));
