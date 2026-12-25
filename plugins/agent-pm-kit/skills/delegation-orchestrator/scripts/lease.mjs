#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Shared-resource lease between PM sessions: one holder per resource at a time.
// Default: read-only
import { main } from "../../../lib/lease.ts";

process.exitCode = main(process.argv.slice(2));
