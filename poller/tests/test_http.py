from __future__ import annotations

import json
import time

import httpx
import pytest

from poller.exceptions import SourceFetchError
from poller.http import USER_AGENT
from poller.tests.conftest import (
    MockTransport,
    html_response,
    json_response,
    make_mock_client,
)


class TestRetryLogic:
    @pytest.mark.asyncio
    async def test_429_twice_then_200(self) -> None:
        transport = MockTransport(
            [
                json_response({"error": "rate limited"}, status=429),
                json_response({"error": "rate limited"}, status=429),
                json_response({"jobs": []}),
            ]
        )
        client = await make_mock_client(transport)
        result = await client.get_json("https://api.example.com/jobs")
        assert result == {"jobs": []}
        assert len(transport.requests) == 3
        await client.close()

    @pytest.mark.asyncio
    async def test_500_three_times_raises(self) -> None:
        transport = MockTransport(
            [
                json_response({"error": "server error"}, status=500),
                json_response({"error": "server error"}, status=500),
                json_response({"error": "server error"}, status=500),
            ]
        )
        client = await make_mock_client(transport)
        with pytest.raises(SourceFetchError, match="HTTP 500 after 3 attempts"):
            await client.get_json(
                "https://api.example.com/jobs",
                source="greenhouse",
                company_slug="test",
            )
        assert len(transport.requests) == 3
        await client.close()

    @pytest.mark.asyncio
    async def test_429_with_retry_after_header(self) -> None:
        transport = MockTransport(
            [
                json_response(
                    {"error": "rate limited"},
                    status=429,
                    headers={"Retry-After": "0.1"},
                ),
                json_response({"ok": True}),
            ]
        )
        client = await make_mock_client(transport)
        result = await client.get_json("https://api.example.com/jobs")
        assert result == {"ok": True}
        assert len(transport.requests) == 2
        await client.close()

    @pytest.mark.asyncio
    async def test_4xx_no_retry(self) -> None:
        transport = MockTransport(
            [
                json_response({"error": "not found"}, status=404),
            ]
        )
        client = await make_mock_client(transport)
        with pytest.raises(SourceFetchError, match="HTTP 404"):
            await client.get_json(
                "https://api.example.com/jobs",
                source="greenhouse",
                company_slug="test",
            )
        assert len(transport.requests) == 1
        await client.close()


class TestRateLimiting:
    @pytest.mark.asyncio
    async def test_same_host_has_delay(self) -> None:
        transport = MockTransport(
            [
                json_response({"a": 1}),
                json_response({"b": 2}),
            ]
        )
        client = await make_mock_client(transport)

        start = time.monotonic()
        await client.get_json("https://api.example.com/first")
        await client.get_json("https://api.example.com/second")
        elapsed = time.monotonic() - start

        assert elapsed >= 1.0
        assert len(transport.requests) == 2
        await client.close()

    @pytest.mark.asyncio
    async def test_different_hosts_no_delay(self) -> None:
        transport_a = MockTransport([json_response({"a": 1})])
        transport_b = MockTransport([json_response({"b": 2})])

        client_a = await make_mock_client(transport_a)
        client_b = await make_mock_client(transport_b)

        start = time.monotonic()
        await client_a.get_json("https://api-a.example.com/first")
        await client_b.get_json("https://api-b.example.com/second")
        elapsed = time.monotonic() - start

        assert elapsed < 2.0
        await client_a.close()
        await client_b.close()


class TestUserAgent:
    @pytest.mark.asyncio
    async def test_user_agent_present(self) -> None:
        transport = MockTransport([json_response({"ok": True})])
        client = await make_mock_client(transport)
        await client.get_json("https://api.example.com/test")

        assert len(transport.requests) == 1
        request = transport.requests[0]
        assert request.headers.get("user-agent") == USER_AGENT
        await client.close()


class TestContentTypeValidation:
    @pytest.mark.asyncio
    async def test_html_response_raises_source_fetch_error(self) -> None:
        transport = MockTransport([html_response("<html>Bad Gateway</html>")])
        client = await make_mock_client(transport)
        with pytest.raises(SourceFetchError, match="expected JSON but got content-type"):
            await client.get_json(
                "https://api.example.com/jobs",
                source="greenhouse",
                company_slug="test",
            )
        await client.close()

    @pytest.mark.asyncio
    async def test_json_content_type_accepted(self) -> None:
        transport = MockTransport([json_response({"jobs": []})])
        client = await make_mock_client(transport)
        result = await client.get_json("https://api.example.com/jobs")
        assert result == {"jobs": []}
        await client.close()

    @pytest.mark.asyncio
    async def test_javascript_content_type_accepted(self) -> None:
        body = json.dumps({"ok": True}).encode()
        resp = httpx.Response(
            status_code=200,
            headers={"content-type": "application/javascript"},
            content=body,
        )
        transport = MockTransport([resp])
        client = await make_mock_client(transport)
        result = await client.get_json("https://api.example.com/test")
        assert result == {"ok": True}
        await client.close()


class TestErrorContext:
    @pytest.mark.asyncio
    async def test_error_includes_source_and_slug(self) -> None:
        transport = MockTransport([json_response({}, status=404)])
        client = await make_mock_client(transport)
        with pytest.raises(SourceFetchError) as exc_info:
            await client.get_json(
                "https://api.example.com/jobs",
                source="lever",
                company_slug="testco",
            )
        assert exc_info.value.source == "lever"
        assert exc_info.value.company_slug == "testco"
        await client.close()

    @pytest.mark.asyncio
    async def test_params_passed_to_request(self) -> None:
        transport = MockTransport([json_response({"ok": True})])
        client = await make_mock_client(transport)
        await client.get_json(
            "https://api.example.com/jobs",
            params={"content": "true", "limit": "100"},
        )
        request = transport.requests[0]
        assert b"content=true" in request.url.raw_path
        assert b"limit=100" in request.url.raw_path
        await client.close()


@pytest.mark.asyncio
async def test_custom_api_key_is_not_forwarded_on_redirect() -> None:
    transport = MockTransport(
        [
            json_response({}, status=302, headers={"Location": "https://other.example.com/search"}),
            json_response({"jobs": []}),
        ]
    )
    client = await make_mock_client(transport)
    try:
        with pytest.raises(SourceFetchError, match="authenticated request redirected"):
            await client.get_json(
                "https://data.usajobs.gov/api/search", headers={"Authorization-Key": "fixture-key"}
            )
        assert len(transport.requests) == 1
    finally:
        await client.close()


class TestWorkdayRateLimits:
    @pytest.mark.asyncio
    async def test_one_refused_board_is_deferred_without_stopping_workday(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.exceptions import RateLimitedError

        transport = MockTransport(
            [json_response({"error": "rate limited"}, status=429) for _ in range(3)]
            + [json_response({"ok": True})]
        )
        client = await make_mock_client(transport)
        with (
            patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
            pytest.raises(RateLimitedError, match="HTTP 429 after 3 attempts"),
        ):
            await client.post_json("https://a.wd5.myworkdayjobs.com/wday/cxs/a/J/jobs")
        assert not client.is_rate_limited("workday")
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            assert await client.get_json("https://b.wd1.myworkdayjobs.com/x") == {"ok": True}
        await client.close()

    @pytest.mark.asyncio
    async def test_refusals_in_a_row_stop_all_workday_requests_this_run(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.exceptions import RateLimitedError
        from poller.http import WORKDAY_BREAKER_STRIKES

        refused = 3 * WORKDAY_BREAKER_STRIKES
        transport = MockTransport(
            [json_response({"error": "rate limited"}, status=429) for _ in range(refused)]
            + [json_response({"ok": True})]
        )
        client = await make_mock_client(transport)
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            for board in range(WORKDAY_BREAKER_STRIKES):
                with pytest.raises(RateLimitedError):
                    await client.post_json(f"https://t{board}.wd5.myworkdayjobs.com/jobs")
        assert client.is_rate_limited("workday")
        # Another tenant shares Workday's limiter: refused without a request.
        with pytest.raises(RateLimitedError):
            await client.get_json("https://b.wd1.myworkdayjobs.com/wday/cxs/b/J/job/x")
        assert len(transport.requests) == refused
        # Other hosts are unaffected.
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            assert await client.get_json("https://api.example.com/jobs") == {"ok": True}
        await client.close()

    @pytest.mark.asyncio
    async def test_a_success_resets_the_refusal_count(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.exceptions import RateLimitedError
        from poller.http import WORKDAY_BREAKER_STRIKES

        limited = [json_response({"error": "rate limited"}, status=429) for _ in range(3)]
        steps = []
        for _ in range(WORKDAY_BREAKER_STRIKES - 1):
            steps += limited
        steps += [json_response({"ok": True})] + limited
        transport = MockTransport(steps)
        client = await make_mock_client(transport)
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            for _ in range(WORKDAY_BREAKER_STRIKES - 1):
                with pytest.raises(RateLimitedError):
                    await client.post_json("https://a.wd5.myworkdayjobs.com/jobs")
            await client.post_json("https://a.wd5.myworkdayjobs.com/jobs")
            with pytest.raises(RateLimitedError):
                await client.post_json("https://a.wd5.myworkdayjobs.com/jobs")
        assert not client.is_rate_limited("workday")
        await client.close()

    @pytest.mark.asyncio
    async def test_slow_mode_queues_all_workday_tenants_at_one_pace(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.http import WORKDAY_SLOW_PACE

        transport = MockTransport([json_response({"ok": True}) for _ in range(2)])
        client = await make_mock_client(transport, slow_workday=True)
        assert client._get_host_lock("a.wd5.myworkdayjobs.com") is client._get_host_lock(
            "b.wd1.myworkdayjobs.com"
        )
        assert client._get_host_lock("api.example.com") is not client._get_host_lock(
            "a.wd5.myworkdayjobs.com"
        )
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock) as sleep:
            await client.get_json("https://a.wd5.myworkdayjobs.com/x")
            await client.get_json("https://b.wd1.myworkdayjobs.com/x")
        # The second tenant waited for the first: one shared pace.
        assert sleep.await_args is not None
        assert sleep.await_args.args[0] >= WORKDAY_SLOW_PACE - 0.1
        await client.close()

    def test_slow_mode_waits_out_a_workday_429(self) -> None:
        from poller.http import WORKDAY_SLOW_429_WAIT, RateLimitedClient

        slow = RateLimitedClient(slow_workday=True)
        fast = RateLimitedClient(slow_workday=False)
        quick = httpx.Response(429, headers={"Retry-After": "1"})
        host = "x.wd1.myworkdayjobs.com"
        assert slow._retry_delay(host, quick, 0) == WORKDAY_SLOW_429_WAIT
        assert slow._retry_delay(host, quick, 1) == 2 * WORKDAY_SLOW_429_WAIT
        assert fast._retry_delay(host, quick, 0) == 1.0
        # Other hosts are not slowed.
        assert slow._retry_delay("api.example.com", quick, 0) == 1.0

    def test_slow_mode_is_read_from_the_environment(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from poller.http import WORKDAY_SLOW_ENV, RateLimitedClient

        monkeypatch.setenv(WORKDAY_SLOW_ENV, "1")
        assert RateLimitedClient().slow_workday
        monkeypatch.setenv(WORKDAY_SLOW_ENV, "0")
        assert not RateLimitedClient().slow_workday
        monkeypatch.delenv(WORKDAY_SLOW_ENV)
        assert not RateLimitedClient().slow_workday

    @pytest.mark.asyncio
    async def test_a_bot_check_fails_only_that_board_without_retrying(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.exceptions import BotCheckError, RateLimitedError

        challenge = httpx.Response(
            429,
            headers={"content-type": "text/html", "cf-mitigated": "challenge"},
            content=b"<html><title>Security Check</title></html>",
        )
        transport = MockTransport([challenge, json_response({"ok": True})])
        client = await make_mock_client(transport, slow_workday=True)
        with (
            patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
            pytest.raises(BotCheckError, match="bot check") as refused,
        ):
            await client.post_json(
                "https://a.wd1.myworkdayjobs.com/wday/cxs/a/J/jobs", source="workday"
            )
        assert not isinstance(refused.value, RateLimitedError)
        assert len(transport.requests) == 1
        assert not client.is_rate_limited("workday")
        # Other Workday boards keep going.
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            assert await client.get_json("https://b.wd5.myworkdayjobs.com/x") == {"ok": True}
        await client.close()

    @pytest.mark.asyncio
    async def test_bot_checks_in_a_row_stop_workday_for_the_run(self) -> None:
        from unittest.mock import AsyncMock, patch

        from poller.exceptions import BotCheckError, RateLimitedError
        from poller.http import WORKDAY_BREAKER_STRIKES

        def challenge() -> httpx.Response:
            return httpx.Response(429, headers={"cf-mitigated": "challenge"}, content=b"<html>")

        transport = MockTransport([challenge() for _ in range(WORKDAY_BREAKER_STRIKES)])
        client = await make_mock_client(transport)
        with patch("poller.http.asyncio.sleep", new_callable=AsyncMock):
            for board in range(WORKDAY_BREAKER_STRIKES):
                with pytest.raises(BotCheckError):
                    await client.post_json(f"https://t{board}.wd1.myworkdayjobs.com/jobs")
            assert client.is_rate_limited("workday")
            with pytest.raises(RateLimitedError):
                await client.post_json("https://next.wd1.myworkdayjobs.com/jobs")
        assert len(transport.requests) == WORKDAY_BREAKER_STRIKES
        await client.close()

    @pytest.mark.asyncio
    async def test_other_hosts_keep_three_attempts(self) -> None:
        from unittest.mock import AsyncMock, patch

        transport = MockTransport(
            [json_response({"error": "rate limited"}, status=429) for _ in range(3)]
        )
        client = await make_mock_client(transport)
        with (
            patch("poller.http.asyncio.sleep", new_callable=AsyncMock),
            pytest.raises(SourceFetchError, match="HTTP 429 after 3 attempts"),
        ):
            await client.get_json("https://api.example.com/jobs")
        assert len(transport.requests) == 3
        await client.close()

    def test_retry_after_is_honoured_but_capped(self) -> None:
        from poller.http import MAX_RETRY_AFTER, RateLimitedClient

        response = httpx.Response(429, headers={"Retry-After": "3600"})
        client = RateLimitedClient(slow_workday=False)
        host = "x.wd1.myworkdayjobs.com"
        assert client._retry_delay(host, response, 0) == MAX_RETRY_AFTER
