#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Installs, verifies and removes the pre-commit gate.
// Default: read-only
import { main } from "../../../lib/project-docs/git-hooks.ts";

process.exitCode = await main(process.argv.slice(2));
