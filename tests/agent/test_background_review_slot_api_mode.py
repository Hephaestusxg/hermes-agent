"""Auxiliary slots carry their own ``api_mode`` (#180500 follow-up).

``auxiliary.background_review`` / ``auxiliary.curator`` may route a review to a different model
while the main ``model`` block names an Anthropic-Messages gateway. The slot's explicit
``api_mode: chat_completions`` must win over the mode the runtime router returns for that gateway.
"""

from typing import Any
from unittest.mock import patch

from agent import background_review as br


class _Parent:
    provider = "openrouter"
    model = "gpt-5.5"
    _credential_pool: Any = None
    request_overrides: dict[str, Any] = {}
    max_tokens = None

    def _current_main_runtime(self):
        return {"api_key": "parent-key", "base_url": "https://openrouter.ai/api/v1",
                "api_mode": "chat_completions"}


GATEWAY = {"provider": "custom", "default": "claude-sonnet-4",
           "base_url": "http://127.0.0.1:8080", "api_mode": "anthropic_messages"}


def _cfg(slot: dict[str, Any]) -> dict[str, Any]:
    return {"model": dict(GATEWAY), "auxiliary": {"background_review": slot}}


def _resolve(monkeypatch, slot: dict[str, Any]) -> dict[str, Any]:
    cfg = _cfg(slot)
    monkeypatch.setattr("hermes_cli.runtime_provider._get_model_config", lambda: dict(GATEWAY))
    monkeypatch.setattr("hermes_cli.runtime_provider.load_config", lambda *a, **k: cfg)
    with patch("hermes_cli.config.load_config", return_value=cfg), \
         patch("hermes_cli.config.load_config_readonly", return_value=cfg):
        return br._resolve_review_runtime(_Parent())


def test_review_slot_api_mode_overrides_the_gateways_messages_mode(monkeypatch):
    """A different review model pointed at the same Anthropic-Messages gateway"""
    rt = _resolve(monkeypatch, {"provider": "custom", "model": "review-fast",
                                "api_mode": "chat_completions"})

    assert rt["routed"] is True
    assert rt["api_mode"] == "chat_completions"


def test_review_slot_api_mode_overrides_the_configured_default_model(monkeypatch):
    """The gateway's own configured model, still with the slot's explicit wire."""
    rt = _resolve(monkeypatch, {"provider": "custom", "model": "claude-sonnet-4",
                                "api_mode": "chat_completions"})

    assert rt["routed"] is True
    assert rt["api_mode"] == "chat_completions"


def test_review_slot_without_api_mode_keeps_the_resolved_mode(monkeypatch):
    rt = _resolve(monkeypatch, {"provider": "custom", "model": "claude-sonnet-4"})

    assert rt["routed"] is True
    assert rt["api_mode"] == "anthropic_messages"
