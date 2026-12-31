"""Auxiliary slots carry their own ``api_mode`` (#180500 follow-up).

The curator review fork resolves through ``resolve_runtime_provider`` (here: a custom gateway the
main ``model`` block configures as ``anthropic_messages``), but an explicit
``auxiliary.curator.api_mode`` must reach the fork's ``AIAgent`` instead of the resolved mode.
"""

import importlib
from pathlib import Path
from typing import Any

import pytest


GATEWAY = {"provider": "custom", "default": "claude-sonnet-4",
           "base_url": "http://127.0.0.1:8080", "api_mode": "anthropic_messages"}


@pytest.fixture()
def curator(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    (home / "skills").mkdir(parents=True)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("HERMES_HOME", str(home))
    import tools.skill_usage as usage

    importlib.reload(usage)
    from agent import curator as module

    importlib.reload(module)
    return module


def _run_review(monkeypatch, curator_module, slot: dict[str, Any]) -> dict[str, Any]:
    captured: dict[str, Any] = {}
    cfg = {"model": dict(GATEWAY), "auxiliary": {"curator": slot}}

    class _StubAgent:
        def __init__(self, *args, **kwargs):
            captured["kwargs"] = kwargs
            self._memory_nudge_interval = 0
            self._skill_nudge_interval = 0
            self._session_messages = []

        def run_conversation(self, user_message=None, **kwargs):
            return {"final_response": "ok"}

        def close(self):
            pass

    monkeypatch.setattr("hermes_cli.runtime_provider._get_model_config", lambda: dict(GATEWAY))
    monkeypatch.setattr("hermes_cli.runtime_provider.load_config", lambda *a, **k: cfg)
    monkeypatch.setattr("hermes_cli.config.load_config", lambda *a, **k: cfg)
    monkeypatch.setattr("hermes_cli.config.load_config_readonly", lambda *a, **k: cfg)
    monkeypatch.setattr("run_agent.AIAgent", _StubAgent)
    meta = curator_module._run_llm_review("review prompt")
    assert meta.get("error") is None, meta.get("error")
    return captured["kwargs"]


def test_curator_slot_api_mode_reaches_the_fork_for_a_different_model(curator, monkeypatch):
    kwargs = _run_review(monkeypatch, curator, {"provider": "custom", "model": "review-fast",
                                                "api_mode": "chat_completions"})

    assert kwargs["api_mode"] == "chat_completions"
    assert kwargs["model"] == "review-fast"


def test_curator_slot_api_mode_reaches_the_fork_for_the_configured_default(curator, monkeypatch):
    kwargs = _run_review(monkeypatch, curator, {"provider": "custom", "model": "claude-sonnet-4",
                                                "api_mode": "chat_completions"})

    assert kwargs["api_mode"] == "chat_completions"
    assert kwargs["model"] == "claude-sonnet-4"


def test_curator_slot_without_api_mode_keeps_the_resolved_mode(curator, monkeypatch):
    kwargs = _run_review(monkeypatch, curator, {"provider": "custom", "model": "claude-sonnet-4"})

    assert kwargs["api_mode"] == "anthropic_messages"
