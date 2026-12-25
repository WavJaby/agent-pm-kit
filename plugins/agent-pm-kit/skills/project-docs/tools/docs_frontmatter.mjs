#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Merges frontmatter fields from a JSON map into documents.
// Default: dry-run
import { main } from "../../../lib/project-docs/frontmatter.ts";

process.exitCode = await main(process.argv.slice(2));
