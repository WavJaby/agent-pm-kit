#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Lists old layouts this version has no code for.
// Default: read-only
import { main } from "../lib/legacy-state.ts";

main(process.argv.slice(2));
