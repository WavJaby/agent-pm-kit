#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Writes a checkout's .claude rule files from its .agents.
// Default: mutating
import { main } from "../lib/project-rules.ts";

main(process.argv.slice(2));
