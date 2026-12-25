#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry: one handler on its own, for sessions that loaded a hooks.json naming this file. The code is lib/session-acct.ts.
import { single } from "../lib/hook-run.ts";

await single("session-acct", process.argv);
