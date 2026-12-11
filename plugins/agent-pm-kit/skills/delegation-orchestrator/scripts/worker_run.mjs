#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from "../../../lib/worker-run.ts";

await main(import.meta.url);
