#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Moves a document or directory and rewrites every reference.
// Default: dry-run
import { main } from "../../../lib/project-docs/move.ts";

process.exitCode = await main(process.argv.slice(2));
