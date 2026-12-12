import "../chunks/chunk-JLRO7XXL.mjs";
import {
  automatedNotices,
  managerMessages
} from "../chunks/chunk-77LYFTOV.mjs";

// plugins/agent-pm-kit/lib/transcripts.mjs
var [command, transcriptPath, since] = process.argv.slice(2);
if (command !== "messages" || !transcriptPath) {
  process.stderr.write("usage: node lib/transcripts.mjs messages <path> [since]\n");
  process.exitCode = 2;
} else {
  process.stdout.write(`${JSON.stringify({ messages: managerMessages(transcriptPath, since), notices: automatedNotices(transcriptPath) })}
`);
}
//# sourceMappingURL=transcripts.mjs.map
