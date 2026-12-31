"""A fallback entry's client and destination agree on one ``api_mode`` (#180500 follow-up).

A ``fallback_chain`` entry without ``api_mode`` naming the configured Claude model at
``model.base_url`` resolves to ``anthropic_messages`` for the destination, so the client must be the
Anthropic wrapper: an OpenAI-wire client would post the planned ``cache_control`` sections to
``/v1/chat/completions``.
"""

from unittest.mock import MagicMock, patch

import pytest

from agent import auxiliary_client as aux


GATEWAY = "http://127.0.0.1:8080"
ENTRY = {"provider": "custom", "model": "claude-sonnet-4", "base_url": GATEWAY}


@pytest.fixture(autouse=True)
def _gateway_config(monkeypatch):
    model_cfg = {"provider": "custom", "default": "claude-sonnet-4",
                 "base_url": GATEWAY, "api_mode": "anthropic_messages"}
    monkeypatch.setattr("hermes_cli.runtime_provider._get_model_config", lambda: dict(model_cfg))
    monkeypatch.setattr("hermes_cli.runtime_provider.load_config", lambda *a, **k: {"model": dict(model_cfg)})


def _build_entry(monkeypatch):
    fake = MagicMock(name="anthropic_client")
    with patch("agent.anthropic_adapter.build_anthropic_client", return_value=fake):
        client, resolved_model = aux._resolve_fallback_entry(dict(ENTRY))
    return client, resolved_model


def test_fallback_client_and_destination_agree_on_anthropic_messages(monkeypatch):
    client, resolved_model = _build_entry(monkeypatch)

    destination = aux._fallback_destination("title", client, resolved_model, "fallback_chain[0](custom)")

    assert isinstance(client, aux.AnthropicAuxiliaryClient), (
        "the Anthropic-Messages gateway must get the Messages client, "
        f"not {type(client).__name__} posting cache_control to /v1/chat/completions")
    assert destination.api_mode == "anthropic_messages"
    assert getattr(client, "_hermes_fallback_destination", None) == destination


def test_fallback_entry_with_declared_chat_completions_keeps_the_openai_client(monkeypatch):
    """An entry that names its own wire still gets exactly that client and destination mode."""
    entry = {**ENTRY, "api_mode": "chat_completions"}
    with patch("agent.anthropic_adapter.build_anthropic_client") as build:
        client, resolved_model = aux._resolve_fallback_entry(entry)

    destination = aux._fallback_destination("title", client, resolved_model, "fallback_chain[0](custom)")

    assert build.call_count == 0
    assert not isinstance(client, aux.AnthropicAuxiliaryClient)
    assert destination.api_mode == "chat_completions"
