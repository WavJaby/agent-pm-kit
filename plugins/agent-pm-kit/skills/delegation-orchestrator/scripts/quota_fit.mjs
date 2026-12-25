#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// %/$ weights per model family and plan, cost per task, and fits.json.
// Default: mutating
import { main } from "../../../lib/quota/fit.ts";

process.exitCode = await main(process.argv.slice(2));
