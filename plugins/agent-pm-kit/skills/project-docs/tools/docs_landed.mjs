#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Lists commits since a date that may have landed one doc item, ranked.
// Default: read-only
import { main } from "../../../lib/project-docs/landed.ts";

process.exitCode = await main(process.argv.slice(2));
