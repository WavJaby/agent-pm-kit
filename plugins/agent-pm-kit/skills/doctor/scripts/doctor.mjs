#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Checks an agent-pm-kit installation and names the fix for each finding.
// Default: read-only
import { main } from "../../../lib/doctor.ts";

await main(process.argv.slice(2));
