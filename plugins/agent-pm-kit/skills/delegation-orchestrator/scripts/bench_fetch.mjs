#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Downloads the routing benchmark values.
// Default: mutating
import { main } from "../../../lib/routing/bench-fetch.ts";

process.exitCode = await main(process.argv.slice(2));
