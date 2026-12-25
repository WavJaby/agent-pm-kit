#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Regenerates a directory's listing from its children's frontmatter.
// Default: dry-run
import { main } from "../../../lib/project-docs/readme.ts";

process.exitCode = await main(process.argv.slice(2));
