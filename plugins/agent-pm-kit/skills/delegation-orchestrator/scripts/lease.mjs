#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../../../lib/lease.ts";

process.exitCode = main(process.argv.slice(2));
