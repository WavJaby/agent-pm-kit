#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../../../lib/project-docs/graph-tool.ts";

process.exitCode = await main(process.argv.slice(2));
