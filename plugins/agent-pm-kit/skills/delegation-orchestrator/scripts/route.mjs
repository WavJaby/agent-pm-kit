#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Picks a worker model and account; shows the model table, trials, offers; records outcomes.
// Default: mutating
import { main } from "../../../lib/routing/route.ts";

process.exitCode = await main(process.argv.slice(2));
