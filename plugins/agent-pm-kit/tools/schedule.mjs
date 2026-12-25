#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Installs, removes and reports the plugin's scheduled jobs.
// Default: read-only
import { main } from "../lib/schedule.ts";

process.exitCode = main(process.argv.slice(2));
