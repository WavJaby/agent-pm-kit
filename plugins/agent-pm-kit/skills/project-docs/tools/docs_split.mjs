#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Splits a document into a file per identified section.
// Default: dry-run
import { main } from "../../../lib/project-docs/split.ts";

process.exitCode = await main(process.argv.slice(2));
