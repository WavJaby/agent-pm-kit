#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Default: read-only
import { main } from "../../../lib/quota/dispatch-cost.ts";

process.exitCode = await main(process.argv.slice(2));
