"""_transcripts.scan: the platform comes from the first recognizable record's keys (path fallback when empty/missing); Claude, Codex and Antigravity transcripts come back as keyed messages.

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
AGY_SESSION = "44444444-4444-4444-8444-444444444444"  # key prefix 44444444
AGY_KEY = "44444444.00000000"
AGY_NOTICE_KEY = "44444444.00000002"
SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n'


class PlatformOf(unittest.TestCase):
    def test_name_rule_fallback(self):
        self.assertEqual(_transcripts.platform_of(Path(f"rollout-2026-12-13T11-46-01-{CODEX_SESSION}.jsonl")), "codex")
        self.assertEqual(_transcripts.platform_of(Path(f"{CLAUDE_SESSION}.jsonl")), "claude")
        self.assertEqual(_transcripts.platform_of(Path(f"brain/{AGY_SESSION}/.system_generated/logs/transcript_full.jsonl")), "antigravity")

    def test_record_keys_override_filename(self):
        with tempfile.TemporaryDirectory() as tmp:
            agy = Path(tmp) / "generic-a.jsonl"
            agy.write_text(json.dumps({"step_index": 0, "type": "USER_INPUT", "content": "hi"}) + "\n", encoding="utf-8")
            codex = Path(tmp) / "generic-b.jsonl"
            codex.write_text(json.dumps({"timestamp": "2026-12-13T11:46:10Z", "type": "session_meta", "payload": {}}) + "\n", encoding="utf-8")
            claude = Path(tmp) / "transcript_full.jsonl"
            claude.write_text(json.dumps({"type": "user", "promptId": CLAUDE_PROMPT, "message": {"role": "user", "content": "hi"}}) + "\n", encoding="utf-8")
            self.assertEqual(_transcripts.platform_of(agy), "antigravity")
            self.assertEqual(_transcripts.platform_of(codex), "codex")
            self.assertEqual(_transcripts.platform_of(claude), "claude")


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

    def test_antigravity_brain_keys_text_and_agent_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            brain = Path(tmp) / "brain" / AGY_SESSION / ".system_generated" / "logs" / "transcript_full.jsonl"
            brain.parent.mkdir(parents=True)
            records = [
                {"step_index": 0, "type": "USER_INPUT", "created_at": "2026-12-19T01:00:00Z",
                 "content": "<USER_REQUEST>\n<t3_code_instructions>\nSynthetic.\n</t3_code_instructions>\n\n<user_request>\nCheck slice G5.\n</user_request>\n</USER_REQUEST>"},
                {"step_index": 1, "type": "SYSTEM_MESSAGE", "created_at": "2026-12-19T01:00:01Z", "content": "hook note"},
                {"step_index": 2, "type": "USER_INPUT", "created_at": "2026-12-19T01:00:02Z",
                 "content": f"<USER_REQUEST>\n<user_request>\n{SENDER}Relayed note.\n</user_request>\n</USER_REQUEST>"},
            ]
            brain.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
            messages, notices = _transcripts.scan([AGY_KEY], None, paths={"44444444": brain})
        self.assertEqual([m["key"] for m in messages[AGY_KEY]], [AGY_KEY])
        self.assertEqual(messages[AGY_KEY][0]["ts"], "2026-12-19T01:00:00Z")
        self.assertEqual(messages[AGY_KEY][0]["parts"]["text"], "Check slice G5.")
        self.assertEqual([n["key"] for n in notices[AGY_NOTICE_KEY]], [AGY_NOTICE_KEY])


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

    def test_antigravity_brain_found_by_key_prefix(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "home"
            brain = home / ".t3" / "userdata" / "providers" / "antigravity" / "inst1" / "antigravity-acp" / "brain" / AGY_SESSION / ".system_generated" / "logs" / "transcript_full.jsonl"
            brain.parent.mkdir(parents=True)
            brain.write_text("", encoding="utf-8")
            env = {"HOME": str(home), "USERPROFILE": str(home), "CODEX_HOME": "", "CLAUDE_CONFIG_DIR": str(Path(tmp) / "claude")}
            with mock.patch.dict(os.environ, env):
                found = _transcripts.session_transcripts("44444444")
        self.assertEqual(found, {brain.resolve()})


if __name__ == "__main__":
    unittest.main()
