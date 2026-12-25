// SPDX-License-Identifier: MIT
// Entry: `--code-files ROOT` prints the code files; else the notes-stop hook handler on its own.
// --code-files is for tests/cli/test_docs_gate.mjs, the handler form for sessions that loaded a hooks.json naming this file. The code is notes-stop-core.ts.
// Default: mutating
import { codeFilesJson } from "./notes-stop-core.ts";
import { single } from "../../../lib/hook-run.ts";

if (process.argv[2] === "--code-files") process.stdout.write(codeFilesJson(process.argv[3]));
else await single("notes-stop", process.argv);
