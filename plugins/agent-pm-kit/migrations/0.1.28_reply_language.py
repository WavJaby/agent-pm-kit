# SPDX-License-Identifier: MIT
"""0.1.28: reply_language moves from the Claude plugin option (userConfig, retired) into <home>/.agent-pm-kit/options.json, the one source every platform reads.

pending: options.json has no reply_language key and the default config dir's settings.json (CLAUDE_CONFIG_DIR, else <home>/.claude) holds a valid BCP-47 reply_language for an agent-pm-kit pluginConfigs entry.
plan: that value copied into options.json; the userConfig entry note (a value left in settings.json pluginConfigs has no effect any more).
apply: writes options.json with the key (other keys kept, temp + replace), reads it back; a failure restores the file's bytes (or removes it when it was absent) and raises. An existing key is never overwritten.
"""
import json
import os
import sys

VERSION = "0.1.28"
SCOPE = "global"  # root = the home directory
SUMMARY = "Reply language: <state>/options.json is the one source (setup writes it); the Claude plugin option reply_language is retired and its set value copied once."
WHILE_PENDING = "language note and lang-check stay off on every platform until it runs (no reply_language in options.json)."

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "delegation-orchestrator", "scripts"))
import _paths  # noqa: E402  read_json, write_json, BCP47: the one implementation


def _opts(root):
    return os.path.join(root, ".agent-pm-kit", "options.json")


def _settings(root):
    return os.path.join(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(root, ".claude"), "settings.json")


def _userconfig(root):
    """-> the first valid reply_language of an agent-pm-kit pluginConfigs entry (options nested or flat); "" when none."""
    try:
        with open(_settings(root), encoding="utf-8-sig") as f:
            settings = json.load(f)
    except (OSError, ValueError):
        return ""
    configs = settings.get("pluginConfigs") if isinstance(settings, dict) else None
    for key, value in (configs.items() if isinstance(configs, dict) else ()):
        if key.split("@")[0] != "agent-pm-kit" or not isinstance(value, dict):
            continue
        opts = value.get("options") if isinstance(value.get("options"), dict) else value
        tag = opts.get("reply_language")
        if isinstance(tag, str) and _paths.BCP47.match(tag.strip()):
            return tag.strip()
    return ""


def pending(root):
    return "reply_language" not in _paths.read_json(_opts(root)) and _userconfig(root) != ""


def plan(root):
    if not pending(root):
        return []
    return [f"{_opts(root)}: reply_language {_userconfig(root)} copied from the Claude plugin option; that userConfig entry is retired (settings.json pluginConfigs keeps its value, unused: setup sets the language now)"]


def apply(root):
    if not pending(root):
        return
    path, tag = _opts(root), _userconfig(root)
    before = open(path, "rb").read() if os.path.isfile(path) else None
    try:
        _paths.write_json(path, {**_paths.read_json(path), "reply_language": tag})
        if _paths.read_json(path).get("reply_language") != tag:
            raise RuntimeError(f"{path}: reply_language did not read back as {tag!r}")
    except BaseException:
        if before is None:
            if os.path.exists(path):
                os.remove(path)
        else:
            with open(path, "wb") as f:
                f.write(before)
        raise
