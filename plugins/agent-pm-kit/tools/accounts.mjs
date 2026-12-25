#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Lists the CLI accounts, or starts claude under one of them.
// Default: mutating
import { main } from "../lib/accounts-tool.ts";

process.exitCode = await main(process.argv.slice(2));
