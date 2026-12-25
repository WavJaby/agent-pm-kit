#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Personal memory store: validates entries, generates the index, imports an entry.
// Default: mutating
import { main } from "../lib/personal-tool.ts";

process.exitCode = main(process.argv.slice(2));
