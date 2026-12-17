#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json WorktreeCreate `create`, WorktreeRemove `remove`): the code is lib/worktree-set.ts#hookMain.
import { hookMain } from "../lib/worktree-set.ts";

hookMain(process.argv[2] ?? "");
