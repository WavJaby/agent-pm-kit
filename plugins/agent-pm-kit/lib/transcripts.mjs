import { platformAdapter } from "./platform/index.ts";

const [command, transcriptPath, since] = process.argv.slice(2);
if (command !== "messages" || !transcriptPath) {
  process.stderr.write("usage: node lib/transcripts.mjs messages <path> [since]\n");
  process.exitCode = 2;
} else {
  const transcript = platformAdapter("claude").transcriptAt(transcriptPath);
  process.stdout.write(`${JSON.stringify({ messages: transcript.managerMessages(since), notices: transcript.automatedNotices() })}\n`);
}
