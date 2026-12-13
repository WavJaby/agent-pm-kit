import { platformAdapter } from "./platform/index.ts";

// node lib/transcripts.mjs messages <path> [since] [--platform claude|codex]; platform defaults to claude.
const argv = process.argv.slice(2);
const flag = argv.indexOf("--platform");
const platform = flag >= 0 ? argv[flag + 1] : "claude";
const [command, transcriptPath, since] = flag >= 0 ? argv.filter((_, i) => i !== flag && i !== flag + 1) : argv;
if (command !== "messages" || !transcriptPath || (platform !== "claude" && platform !== "codex")) {
  process.stderr.write("usage: node lib/transcripts.mjs messages <path> [since] [--platform claude|codex]\n");
  process.exitCode = 2;
} else {
  const transcript = platformAdapter(platform).transcriptAt(transcriptPath);
  process.stdout.write(`${JSON.stringify({ messages: transcript.managerMessages(since), notices: transcript.automatedNotices() })}\n`);
}
