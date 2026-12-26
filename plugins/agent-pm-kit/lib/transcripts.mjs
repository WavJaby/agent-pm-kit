import "../chunks/chunk-ADJ62FA4.mjs";
import {
  platformAdapter,
  transcriptPlatform
} from "../chunks/chunk-G4PVGOS6.mjs";
import {
  PLATFORM_NAMES
} from "../chunks/chunk-NZAMWIVQ.mjs";
import "../chunks/chunk-MSMOFQSU.mjs";
import "../chunks/chunk-5IZVCS4I.mjs";
import "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/transcripts.mjs
var argv = process.argv.slice(2);
var flag = argv.indexOf("--platform");
var explicit = flag >= 0 ? argv[flag + 1] : void 0;
var [command, transcriptPath, since] = flag >= 0 ? argv.filter((_, i) => i !== flag && i !== flag + 1) : argv;
if (command !== "messages" || !transcriptPath || flag >= 0 && !PLATFORM_NAMES.includes(explicit)) {
  process.stderr.write(`usage: node lib/transcripts.mjs messages <path> [since] [--platform ${PLATFORM_NAMES.join("|")}]
`);
  process.exitCode = 2;
} else {
  const platform = explicit ?? transcriptPlatform(transcriptPath);
  const transcript = platformAdapter(platform).transcriptAt(transcriptPath);
  process.stdout.write(`${JSON.stringify({ messages: transcript.managerMessages(since), notices: transcript.automatedNotices() })}
`);
}
//# sourceMappingURL=transcripts.mjs.map
