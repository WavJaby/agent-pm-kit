#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Fetch a paper's own source into `docs/.agent/papers/` and read it locally.
// Default: mutating
import { main } from "../../../lib/project-docs/paper.ts";

process.exitCode = await main(process.argv.slice(2));
