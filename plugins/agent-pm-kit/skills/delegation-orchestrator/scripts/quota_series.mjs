#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// % per $ of the 5 h quota, per interval and account.
// Default: mutating
import { main } from "../../../lib/quota/series.ts";

process.exitCode = await main(process.argv.slice(2));
