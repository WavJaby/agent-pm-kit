#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Shows the project state derived from docs, git and ledger; checks brief ids.
// Default: read-only
import { main } from "../../../lib/project-docs/state.ts";

process.exitCode = await main(process.argv.slice(2));
