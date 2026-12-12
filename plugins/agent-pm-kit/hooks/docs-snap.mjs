#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json PreCompact + Stop): the code is lib/docs-snap.ts.
import { main } from "../lib/docs-snap.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
