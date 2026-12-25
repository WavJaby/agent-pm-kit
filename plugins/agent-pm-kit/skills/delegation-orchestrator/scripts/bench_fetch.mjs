#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../../../lib/routing/bench-fetch.ts";

process.exitCode = await main(process.argv.slice(2));
