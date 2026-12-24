// Entry (hooks.json Stop and UserPromptSubmit `prompt`; tests/cli/test_docs_gate.mjs `--code-files`): calls main() of notes-stop-core.ts. The code is there.
import { main } from "./notes-stop-core.ts";
import { platformOf } from "../../../lib/platform/index.ts";

await main(platformOf(process.argv));
