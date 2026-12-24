#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../lib/config-tool.ts";

process.exitCode = main(process.argv.slice(2));
