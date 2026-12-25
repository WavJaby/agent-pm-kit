#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Writes the HTML quota report: used %, spend, %/$ fits, forecasts per plan and platform.
// Default: mutating
import { main } from "../../../lib/quota/report/cli.ts";

process.exitCode = await main(process.argv.slice(2));
