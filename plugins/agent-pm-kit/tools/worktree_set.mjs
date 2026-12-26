#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Worktree set: a code worktree with one per private repo inside it.
// Default: read-only
import { main } from "../lib/worktree-set.ts";

await main(process.argv.slice(2));
