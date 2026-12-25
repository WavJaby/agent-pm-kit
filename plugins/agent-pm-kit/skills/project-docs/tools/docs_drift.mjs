#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Checks what the docs claim against files and git: names, leaks, layout, generated blocks.
// Default: read-only
import { main } from "../../../lib/project-docs/drift.ts";

process.exitCode = await main(process.argv.slice(2));
