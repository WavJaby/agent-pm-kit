// Entry (hooks.json Stop and UserPromptSubmit `prompt`; selftest `--code-files`): calls main() of notes-stop-core.ts. The code is there.
import { main } from "./notes-stop-core.ts";
import { platformOf } from "../../../lib/platform/index.ts";

main(platformOf(process.argv));
