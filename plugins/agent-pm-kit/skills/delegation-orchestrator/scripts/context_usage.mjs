#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// A session's context size, the PM's pacing band and derived session state.
// Default: read-only
import { main } from "../../../lib/context-usage.ts";

process.exitCode = await main(process.argv.slice(2));
