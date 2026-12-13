"""_transcripts.scan: the platform comes from the file name (Codex `rollout-*.jsonl`, else Claude `<session>.jsonl`); a Codex rollout's UserMessage items come back as keyed messages.

Reads: skills/project-docs/tools/_transcripts.py, lib/transcripts.mjs (node); temp files only, cwd not the repo
Default: read-only (writes temp files under a TemporaryDirectory, deleted on exit)
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

PLUGIN = Path(os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")))
sys.path.insert(0, str(PLUGIN / "skills" / "project-docs" / "tools"))

import _transcripts  # noqa: E402

# Placeholder UUIDs from lint_public ALLOWED (the public-content lint flags other UUID shapes).
CODEX_SESSION = "66666666-6666-4666-8666-666666666666"  # key prefix 66666666
CODEX_ITEM = "55555555-5555-4555-8555-555555555555"  # key tail 55555555
CODEX_KEY = "66666666.55555555"
CODEX_TURN = "11111111-1111-4111-8111-111111111111"
CLAUDE_SESSION = "f0e1d2c3"
CLAUDE_PROMPT = "44444444-4444-4444-8444-444444444444"


class PlatformOf(unittest.TestCase):
    def test_name_rule(self):
        self.assertEqual(_transcripts.platform_of(Path(f"rollout-2026-12-13T11-46-01-{CODEX_SESSION}.jsonl")), "codex")
        self.assertEqual(_transcripts.platform_of(Path(f"{CLAUDE_SESSION}.jsonl")), "claude")


class ScanPlatform(unittest.TestCase):
    def test_codex_rollout_keys_and_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / f"rollout-2026-12-13T11-46-01-{CODEX_SESSION}.jsonl"
            record = {
                "timestamp": "2026-12-13T11:46:10.000Z",
                "type": "event_msg",
                "payload": {"type": "item_completed", "turn_id": CODEX_TURN,
                            "item": {"type": "UserMessage", "id": CODEX_ITEM, "content": [{"type": "text", "text": "Please check the plan."}]}},
            }
            rollout.write_text(json.dumps(record) + "\n", encoding="utf-8")
            messages, notices = _transcripts.scan([CODEX_KEY], None, paths={"66666666": rollout})
        self.assertEqual(notices, {})
        self.assertEqual([m["key"] for m in messages[CODEX_KEY]], [CODEX_KEY])
        self.assertEqual(messages[CODEX_KEY][0]["ts"], "2026-12-13T11:46:10.000Z")
        self.assertEqual(messages[CODEX_KEY][0]["parts"]["text"], "Please check the plan.")

    def test_claude_transcript_keeps_claude_reader(self):
        with tempfile.TemporaryDirectory() as tmp:
            transcript = Path(tmp) / f"{CLAUDE_SESSION}.jsonl"
            record = {"type": "user", "promptId": CLAUDE_PROMPT, "uuid": "u1", "timestamp": "2026-12-13T11:46:10.000Z",
                      "message": {"role": "user", "content": "hello there"}}
            transcript.write_text(json.dumps(record) + "\n", encoding="utf-8")
            key = f"{CLAUDE_SESSION}.44444444"
            messages, _ = _transcripts.scan([key], None, paths={CLAUDE_SESSION: transcript})
        self.assertEqual([m["key"] for m in messages[key]], [key])
        self.assertEqual(messages[key][0]["parts"]["text"], "hello there")


class SessionTranscripts(unittest.TestCase):
    def test_codex_rollout_found_by_key_prefix_under_codex_home(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "home"
            sessions = home / ".codex" / "sessions" / "2026" / "12" / "13"
            sessions.mkdir(parents=True)
            rollout = sessions / f"rollout-2026-12-13T11-46-01-{CODEX_SESSION}.jsonl"
            rollout.write_text("", encoding="utf-8")
            env = {"HOME": str(home), "USERPROFILE": str(home), "CODEX_HOME": "", "CLAUDE_CONFIG_DIR": str(Path(tmp) / "claude")}
            with mock.patch.dict(os.environ, env):
                found = _transcripts.session_transcripts("66666666")
        self.assertEqual(found, {rollout.resolve()})


if __name__ == "__main__":
    unittest.main()
