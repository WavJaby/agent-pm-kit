#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry: one handler on its own, for sessions that loaded a hooks.json naming this file. The code is lib/language-note.ts.
import { single } from "../lib/hook-run.ts";

await single("language-note", process.argv);
