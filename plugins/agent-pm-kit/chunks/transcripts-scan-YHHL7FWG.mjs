import {
  contextReaders
} from "./chunk-2GRO6DOA.mjs";
import "./chunk-SYH6ITXW.mjs";
import "./chunk-7AJ4MZHJ.mjs";
import "./chunk-BAMRVMWH.mjs";
import "./chunk-ENPIDIIG.mjs";
import {
  ownSession,
  platformAdapter,
  transcriptPlatform
} from "./chunk-2QVKKKRZ.mjs";
import {
  PLATFORM_NAMES
} from "./chunk-6RCMHGIC.mjs";
import "./chunk-MSMOFQSU.mjs";
import "./chunk-5IZVCS4I.mjs";
import {
  realPath
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/transcripts-scan.ts
var TranscriptError = class extends Error {
};
var KEY_CHARS = 8;
var byKey = null;
var listed = () => byKey ??= (async () => {
  const found = await Promise.all(PLATFORM_NAMES.map(async (p) => (await contextReaders[p].transcripts()).map((file) => ({ file, key: platformAdapter(p).transcriptAt(file).sessionKey }))));
  return new Map([...groupBy(found.flat(), (f) => f.key ?? "")].map(([key, files]) => [key, files.map((f) => f.file)]));
})();
async function sessionTranscripts(prefix) {
  const own = ownSession();
  if (own?.startsWith(prefix)) {
    const file = await contextReaders.claude.find(own) ?? await contextReaders.antigravity.find(own);
    return file ? [realPath(file)] : [];
  }
  return [...new Set(((await listed()).get(prefix) ?? []).map(realPath))];
}
function read(file, since, what) {
  try {
    const transcript = platformAdapter(transcriptPlatform(file)).transcriptAt(file);
    return { messages: transcript.managerMessages(since), notices: transcript.automatedNotices() };
  } catch (e) {
    throw new TranscriptError(`${what}: cannot read the transcript: ${e.message}`, { cause: e });
  }
}
var sessionPrefix = (key) => key.split(".", 1)[0];
function groupBy(items, keyOf) {
  const out = /* @__PURE__ */ new Map();
  for (const x of items) {
    const k = keyOf(x), group = out.get(k);
    if (group) group.push(x);
    else out.set(k, [x]);
  }
  return out;
}
var asked = (keys) => `msgs ${keys.join(", ")}`;
async function sessionKeys(session, since) {
  for (const platform of PLATFORM_NAMES) {
    const file = await contextReaders[platform].find(session);
    if (file) return read(file, since, `session ${session}`).messages.map((m) => m.key);
  }
  throw new TranscriptError(`no local transcript of session ${session}`);
}
async function scan(keys, since) {
  const messages = [];
  for (const [prefix, own] of groupBy(keys, sessionPrefix)) {
    const files = await sessionTranscripts(prefix);
    if (files.length !== 1) throw new TranscriptError(`${asked(own)}: expected one local transcript for session ${prefix}, found ${files.length}`);
    messages.push(...read(files[0], since, asked(own)).messages);
  }
  return groupBy(messages, (m) => m.key);
}
async function storedText(keys) {
  const out = /* @__PURE__ */ new Map();
  for (const [prefix, own] of groupBy(keys, sessionPrefix)) {
    const files = await sessionTranscripts(prefix);
    if (files.length !== 1) {
      for (const key of own) out.set(key, { why: files.length ? `ambiguous: ${files.length} transcripts` : "no transcript on this host" });
      continue;
    }
    const { messages, notices } = read(files[0], void 0, asked(own));
    for (const key of own) {
      const named = messages.filter((m) => m.key === key);
      const hits = named.length ? named : messages.filter((m) => m.uuid && `${sessionPrefix(m.key)}.${m.uuid.slice(0, KEY_CHARS)}` === key);
      const [hit] = hits;
      if (hits.length > 1) out.set(key, { why: `ambiguous: ${hits.length} messages` });
      else if (hit) out.set(key, { ts: hit.ts, parts: hit.parts ?? { text: "", quotes: [] } });
      else out.set(key, notices.some((n) => n.key === key) ? { notice: true } : { why: "not found in its transcript" });
    }
  }
  return out;
}
export {
  TranscriptError,
  scan,
  sessionKeys,
  storedText
};
//# sourceMappingURL=transcripts-scan-YHHL7FWG.mjs.map
