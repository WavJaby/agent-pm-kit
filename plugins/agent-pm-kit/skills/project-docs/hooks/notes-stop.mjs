// SPDX-License-Identifier: MIT
// Entry: `--code-files ROOT` (tests/cli/test_docs_gate.mjs); else one handler on its own, for sessions that loaded a hooks.json naming this file. The code is notes-stop-core.ts.
import { codeFilesJson } from "./notes-stop-core.ts";
import { single } from "../../../lib/hook-run.ts";
import { platformOf } from "../../../lib/platform/index.ts";

if (process.argv[2] === "--code-files") process.stdout.write(codeFilesJson(process.argv[3]));
else await single("notes-stop", platformOf(process.argv), process.argv.slice(2));
