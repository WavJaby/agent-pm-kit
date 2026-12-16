import "../chunks/chunk-JSB5YLDV.mjs";
import {
  platformAdapter
} from "../chunks/chunk-SMUGPS5W.mjs";

// plugins/agent-pm-kit/lib/transcripts.mjs
var argv = process.argv.slice(2);
var flag = argv.indexOf("--platform");
var platform = flag >= 0 ? argv[flag + 1] : "claude";
var [command, transcriptPath, since] = flag >= 0 ? argv.filter((_, i) => i !== flag && i !== flag + 1) : argv;
if (command !== "messages" || !transcriptPath || platform !== "claude" && platform !== "codex") {
  process.stderr.write("usage: node lib/transcripts.mjs messages <path> [since] [--platform claude|codex]\n");
  process.exitCode = 2;
} else {
  const transcript = platformAdapter(platform).transcriptAt(transcriptPath);
  process.stdout.write(`${JSON.stringify({ messages: transcript.managerMessages(since), notices: transcript.automatedNotices() })}
`);
}
//# sourceMappingURL=transcripts.mjs.map
