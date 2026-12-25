#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Renumbers a section id and rewrites its references.
// Default: dry-run
import { main } from "../../../lib/project-docs/renumber.ts";

process.exitCode = await main(process.argv.slice(2));
