#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Records and shows project state: manager requests, item states, commits.
// Default: mutating
import { main } from "../../../lib/project-docs/state-tool.ts";

process.exitCode = await main(process.argv.slice(2));
