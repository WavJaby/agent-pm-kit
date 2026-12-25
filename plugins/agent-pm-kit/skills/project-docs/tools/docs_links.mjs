#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Resolves doc -> code citations against git; affirm records a review.
// Default: read-only
import { main } from "../../../lib/project-docs/links.ts";

process.exitCode = await main(process.argv.slice(2));
