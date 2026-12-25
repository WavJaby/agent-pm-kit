#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Hidden engineering notes, one `.note` file per annotated source file.
// Default: read-only
import { main } from "../../../lib/project-docs/notes.ts";

process.exitCode = await main(process.argv.slice(2));
