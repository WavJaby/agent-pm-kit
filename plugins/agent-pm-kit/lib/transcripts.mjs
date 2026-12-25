// SPDX-License-Identifier: MIT
// Prints the messages of one session transcript of any platform.
// Default: read-only
import { platformAdapter, transcriptPlatform } from "./platform/index.ts";
import { PLATFORM_NAMES } from "./platform/types.ts";

// node lib/transcripts.mjs messages <path> [since] [--platform claude|codex|antigravity]; omitted --platform picks the format by record keys.
const argv = process.argv.slice(2);
const flag = argv.indexOf("--platform");
const explicit = flag >= 0 ? argv[flag + 1] : undefined;
const [command, transcriptPath, since] = flag >= 0 ? argv.filter((_, i) => i !== flag && i !== flag + 1) : argv;
if (command !== "messages" || !transcriptPath || (flag >= 0 && !PLATFORM_NAMES.includes(explicit))) {
  process.stderr.write(`usage: node lib/transcripts.mjs messages <path> [since] [--platform ${PLATFORM_NAMES.join("|")}]\n`);
  process.exitCode = 2;
} else {
  const platform = explicit ?? transcriptPlatform(transcriptPath);
  const transcript = platformAdapter(platform).transcriptAt(transcriptPath);
  process.stdout.write(`${JSON.stringify({ messages: transcript.managerMessages(since), notices: transcript.automatedNotices() })}\n`);
}
