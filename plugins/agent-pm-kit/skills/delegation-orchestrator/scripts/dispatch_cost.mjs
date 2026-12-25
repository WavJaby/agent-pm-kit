#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../../../lib/quota/dispatch-cost.ts";

process.exitCode = await main(process.argv.slice(2));
