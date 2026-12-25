#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Walks the docs corpus as one graph: around, path, candidates, modules, json.
// Default: read-only; modules --write-stubs writes
import { main } from "../../../lib/project-docs/graph-tool.ts";

process.exitCode = await main(process.argv.slice(2));
