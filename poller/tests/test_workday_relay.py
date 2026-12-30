"""The hourly run reads Workday through the relay Worker (relay/worker.js)."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from poller.exceptions import BotCheckError, RateLimitedError
from poller.http import (
    WORKDAY_BREAKER_STRIKES,
    WORKDAY_RELAY_ENV,
    WORKDAY_RELAY_KEY_ENV,
    RateLimitedClient,
    WorkdayRelayTransport,
    workday_relay_from_env,
)
from poller.tests.conftest import MockTransport, json_response

RELAY = "https://nightjar-workday-relay.example.workers.dev/"
BOARD = "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/jobs"


def challenge() -> httpx.Response:
    return httpx.Response(
        429, headers={"cf-mitigated": "challenge", "content-type": "text/html"}, content=b"<html>"
    )


async def relayed_client(inner: MockTransport) -> RateLimitedClient:
    client = RateLimitedClient(workday_relay=WorkdayRelayTransport(RELAY, "the-key", inner=inner))
    await client._get_client()
    return client


@pytest.mark.asyncio
async def test_a_workday_request_goes_through_the_relay_unchanged() -> None:
    inner = MockTransport([json_response({"total": 1, "jobPostings": []})])
    client = await relayed_client(inner)
    body = {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": "intern"}
    assert await client.post_json(BOARD, json_body=body, source="workday") == {
        "total": 1,
        "jobPostings": [],
    }
    sent = inner.requests[0]
    assert sent.method == "POST"
    assert str(sent.url).startswith(RELAY)
    assert sent.url.params["u"] == BOARD
    assert sent.headers["x-relay-key"] == "the-key"
    assert sent.headers["content-type"] == "application/json"
    assert json.loads(sent.content) == body
    await client.close()


@pytest.mark.asyncio
async def test_only_workday_goes_through_the_relay() -> None:
    client = await relayed_client(MockTransport([json_response({})]))
    http = client._client
    assert http is not None
    assert isinstance(http._transport_for_url(httpx.URL(BOARD)), WorkdayRelayTransport)
    for other in (
        "https://boards-api.greenhouse.io/v1/boards/x/jobs",
        "https://myworkdayjobs.com.evil.example/x",
    ):
        assert not isinstance(http._transport_for_url(httpx.URL(other)), WorkdayRelayTransport)
    await client.close()


@pytest.mark.asyncio
async def test_through_the_relay_bot_checks_rule_out_only_their_own_boards() -> None:
    inner = MockTransport(
        [challenge() for _ in range(WORKDAY_BREAKER_STRIKES)] + [json_response({"ok": True})]
    )
    client = await relayed_client(inner)
    with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
        for board in range(WORKDAY_BREAKER_STRIKES):
            with pytest.raises(BotCheckError):
                await client.post_json(
                    f"https://t{board}.wd1.myworkdayjobs.com/wday/cxs/t/x/jobs", source="workday"
                )
        assert not client.is_rate_limited("workday")
        # The boards that answer the relay are still read.
        assert await client.post_json(
            "https://ok.wd1.myworkdayjobs.com/wday/cxs/ok/x/jobs", source="workday"
        ) == {"ok": True}
    await client.close()


@pytest.mark.asyncio
async def test_through_the_relay_real_rate_limits_still_stop_workday() -> None:
    inner = MockTransport([json_response({"error": "slow down"}, status=429)])
    client = await relayed_client(inner)
    with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
        for board in range(WORKDAY_BREAKER_STRIKES):
            with pytest.raises(RateLimitedError):
                await client.post_json(
                    f"https://t{board}.wd1.myworkdayjobs.com/wday/cxs/t/x/jobs", source="workday"
                )
    assert client.is_rate_limited("workday")
    await client.close()


@pytest.mark.asyncio
async def test_a_refusal_from_the_relay_itself_is_an_error_not_a_bot_check() -> None:
    refused = httpx.Response(
        401, headers={"content-type": "text/plain", "x-relay-refused": "1"}, content=b"wrong key"
    )
    client = await relayed_client(MockTransport([refused]))
    with pytest.raises(Exception, match="HTTP 401"):
        await client.post_json(BOARD, source="workday")
    assert not client.is_rate_limited("workday")
    await client.close()


def test_the_relay_needs_both_its_address_and_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(WORKDAY_RELAY_ENV, raising=False)
    monkeypatch.delenv(WORKDAY_RELAY_KEY_ENV, raising=False)
    assert workday_relay_from_env() is None
    monkeypatch.setenv(WORKDAY_RELAY_ENV, RELAY)
    assert workday_relay_from_env() is None
    monkeypatch.setenv(WORKDAY_RELAY_KEY_ENV, "k")
    assert isinstance(workday_relay_from_env(), WorkdayRelayTransport)
    monkeypatch.setenv(WORKDAY_RELAY_ENV, "http://plain.example/")
    with pytest.raises(ValueError, match="https"):
        workday_relay_from_env()
    monkeypatch.setenv(WORKDAY_RELAY_ENV, "http://localhost:8799/")
    assert isinstance(workday_relay_from_env(), WorkdayRelayTransport)
    monkeypatch.setenv(WORKDAY_RELAY_ENV, "http://localhost.evil.example/")
    with pytest.raises(ValueError, match="https"):
        workday_relay_from_env()
