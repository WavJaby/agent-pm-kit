// SPDX-License-Identifier: MIT
// Manager-message words, read from the local transcripts at query time. A message key = session prefix + "." + message id prefix; its record is the one the platform's `managerMessages` gives in the session's one local transcript. The ledger keeps keys only; nothing is written.
// Python twin _transcripts.py stays until docs_state.mjs and docs_graph.py are ported; tests/test_transcripts_scan.mjs holds both equal.
import { realPath } from "./paths.ts";
import { contextReaders } from "./platform/context.ts";
import { ownSession, platformAdapter, transcriptPlatform } from "./platform/index.ts";
import { PLATFORM_NAMES, type ManagerMessage, type MessageParts, type Notice } from "./platform/types.ts";

/** A transcript lookup failed: several or no transcript where one is needed, or one that cannot be read. */
export class TranscriptError extends Error {}

const KEY_CHARS = 8; // each half of a message key; a Codex key takes the session id's end, since UUIDv7 ids of one time window share their start

let byKey: Promise<Map<string, string[]>> | null = null;
/** Session key -> its transcript files on this host. Listed once per process: the three platforms' homes hold thousands. */
const listed = (): Promise<Map<string, string[]>> => byKey ??= (async () => {
  const found = await Promise.all(PLATFORM_NAMES.map(async (p) => (await contextReaders[p].transcripts()).map((file) => ({ file, key: platformAdapter(p).transcriptAt(file).sessionKey }))));
  return new Map([...groupBy(found.flat(), (f) => f.key ?? "")].map(([key, files]) => [key, files.map((f) => f.file)]));
})();

/** Local transcript files of a message key's session: the own session's file, else every session whose key is the prefix. Callers need exactly one. */
async function sessionTranscripts(prefix: string): Promise<string[]> {
  const own = ownSession();
  if (own?.startsWith(prefix)) {
    const file = await contextReaders.claude.find(own) ?? await contextReaders.antigravity.find(own);
    return file ? [realPath(file)] : [];
  }
  return [...new Set(((await listed()).get(prefix) ?? []).map(realPath))]; // linked config dirs name one file twice
}

/** `what` opens the TranscriptError text. */
function read(file: string, since: string | undefined, what: string): { messages: ManagerMessage[]; notices: Notice[] } {
  try {
    const transcript = platformAdapter(transcriptPlatform(file)).transcriptAt(file);
    return { messages: transcript.managerMessages(since), notices: transcript.automatedNotices() };
  } catch (e) {
    throw new TranscriptError(`${what}: cannot read the transcript: ${(e as Error).message}`, { cause: e });
  }
}

const sessionPrefix = (key: string): string => key.split(".", 1)[0] as string;
function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of items) { const k = keyOf(x), group = out.get(k); if (group) group.push(x); else out.set(k, [x]); }
  return out;
}
const asked = (keys: readonly string[]): string => `msgs ${keys.join(", ")}`;

/** Manager message keys at or after `since` of the session with this full id, in transcript order. TranscriptError when no platform has a local transcript of it, or it cannot be read. */
export async function sessionKeys(session: string, since?: string): Promise<string[]> {
  for (const platform of PLATFORM_NAMES) {
    const file = await contextReaders[platform].find(session);
    if (file) return read(file, since, `session ${session}`).messages.map((m) => m.key);
  }
  throw new TranscriptError(`no local transcript of session ${session}`);
}

/** key -> manager messages at or after `since`, for every message of the sessions of `keys`. TranscriptError unless each session has exactly one transcript. */
export async function scan(keys: readonly string[], since?: string): Promise<Map<string, ManagerMessage[]>> {
  const messages: ManagerMessage[] = [];
  for (const [prefix, own] of groupBy(keys, sessionPrefix)) {
    const files = await sessionTranscripts(prefix);
    if (files.length !== 1) throw new TranscriptError(`${asked(own)}: expected one local transcript for session ${prefix}, found ${files.length}`);
    messages.push(...read(files[0] as string, since, asked(own)).messages);
  }
  return groupBy(messages, (m) => m.key);
}

/** The words of a manager message | an automated task notice | why there are none. */
export type StoredText = { ts: any; parts: MessageParts } | { notice: true } | { why: string };

/** key -> its StoredText. A key with no record of its own resolves by the record id (`<session>.<uuid first 8>`, the form of old ledger rows). TranscriptError when a transcript cannot be read. */
export async function storedText(keys: readonly string[]): Promise<Map<string, StoredText>> {
  const out = new Map<string, StoredText>();
  for (const [prefix, own] of groupBy(keys, sessionPrefix)) {
    const files = await sessionTranscripts(prefix);
    if (files.length !== 1) {
      for (const key of own) out.set(key, { why: files.length ? `ambiguous: ${files.length} transcripts` : "no transcript on this host" });
      continue;
    }
    const { messages, notices } = read(files[0] as string, undefined, asked(own));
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
