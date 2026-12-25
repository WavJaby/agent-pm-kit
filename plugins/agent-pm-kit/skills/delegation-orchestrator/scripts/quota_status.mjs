#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Quota state, room, burn rates and resets, one line per account.
// Default: mutating
import { main } from "../../../lib/routing/accounts.ts";

process.exitCode = await main(process.argv.slice(2));
