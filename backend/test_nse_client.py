"""Unit tests for hardened NSE client headers, proxy wiring, warmup fallback, and 403 cooldown."""

import asyncio
import json
import os
import tempfile
import time
from pathlib import Path

import httpx

import main
import nse_client
from nse_client import (
    API_HEADERS,
    BASE_HEADERS,
    HOME_HEADERS,
    NSE_HOME,
    NSE_WARMUP_URL,
    NSEClient,
    format_nse_error,
)


def _http_status_error(status_code: int, url: str = NSE_HOME) -> httpx.HTTPStatusError:
    req = httpx.Request("GET", url)
    resp = httpx.Response(status_code, request=req)
    return httpx.HTTPStatusError(
        f"Client error '{status_code}' for url '{url}'\n"
        f"For more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/{status_code}",
        request=req,
        response=resp,
    )


def test_format_nse_error_403_and_other_errors():
    err_403 = _http_status_error(403)
    msg_403 = format_nse_error(err_403)
    assert "403" in msg_403
    assert "NSE_PROXY_URL" in msg_403
    assert "developer.mozilla.org" not in msg_403
    assert "httpx" not in msg_403.lower()

    err_401 = _http_status_error(401)
    msg_401 = format_nse_error(err_401)
    assert "401" in msg_401
    assert "developer.mozilla.org" not in msg_401

    err_503 = _http_status_error(503)
    msg_503 = format_nse_error(err_503)
    assert "503" in msg_503
    assert "developer.mozilla.org" not in msg_503

    msg_timeout = format_nse_error(httpx.ReadTimeout("timed out"))
    assert "timed out" in msg_timeout.lower()
    assert "developer.mozilla.org" not in msg_timeout

    msg_other = format_nse_error(RuntimeError("unexpected parse error"))
    assert "unexpected parse error" in msg_other
    assert "developer.mozilla.org" not in msg_other


def test_browser_headers_complete():
    for key in (
        "User-Agent",
        "Accept-Language",
        "Accept-Encoding",
        "Cache-Control",
        "Sec-Ch-Ua",
        "Sec-Ch-Ua-Mobile",
        "Sec-Ch-Ua-Platform",
    ):
        assert key in BASE_HEADERS and BASE_HEADERS[key]
    assert "br" in BASE_HEADERS["Accept-Encoding"]

    assert HOME_HEADERS["Upgrade-Insecure-Requests"] == "1"
    assert HOME_HEADERS["Sec-Fetch-Dest"] == "document"
    assert HOME_HEADERS["Sec-Fetch-Mode"] == "navigate"

    assert API_HEADERS["Origin"] == NSE_HOME
    assert API_HEADERS["Referer"] == NSE_WARMUP_URL
    assert API_HEADERS["Sec-Fetch-Mode"] == "cors"
    assert API_HEADERS["Sec-Fetch-Site"] == "same-origin"


def test_prime_cookies_fallback_to_warmup_url_on_403():
    async def _run():
        visited = []

        def handler(request: httpx.Request) -> httpx.Response:
            visited.append(str(request.url))
            if str(request.url).rstrip("/") == NSE_HOME:
                return httpx.Response(403, request=request)
            if str(request.url) == NSE_WARMUP_URL:
                return httpx.Response(200, request=request, text="ok")
            return httpx.Response(404, request=request)

        client = NSEClient()
        await client.close()
        client._client = httpx.AsyncClient(
            headers=BASE_HEADERS,
            transport=httpx.MockTransport(handler),
            follow_redirects=True,
        )
        try:
            await client.prime_cookies(force=True)
            assert len(visited) == 2
            assert visited[0].rstrip("/") == NSE_HOME
            assert visited[1] == NSE_WARMUP_URL
            assert client._cookie_ts > 0
        finally:
            await client.close()

        # If both home (401) and warmup (403) fail, it raises HTTPStatusError after trying warmup
        visited_fail = []

        def handler_fail(request: httpx.Request) -> httpx.Response:
            visited_fail.append(str(request.url))
            if str(request.url).rstrip("/") == NSE_HOME:
                return httpx.Response(401, request=request)
            return httpx.Response(403, request=request)

        client2 = NSEClient()
        await client2.close()
        client2._client = httpx.AsyncClient(
            headers=BASE_HEADERS,
            transport=httpx.MockTransport(handler_fail),
            follow_redirects=True,
        )
        try:
            raised = None
            try:
                await client2.prime_cookies(force=True)
            except httpx.HTTPStatusError as exc:
                raised = exc
            assert raised is not None
            assert raised.response.status_code == 403
            assert len(visited_fail) == 2
        finally:
            await client2.close()

    asyncio.run(_run())


def test_nse_proxy_url_wiring():
    orig_env = os.environ.get("NSE_PROXY_URL")
    orig_async_client = nse_client.httpx.AsyncClient
    captured_kwargs = []

    class _FakeAsyncClient:
        def __init__(self, **kwargs):
            captured_kwargs.append(kwargs)

        async def aclose(self):
            return None

    nse_client.httpx.AsyncClient = _FakeAsyncClient
    try:
        os.environ["NSE_PROXY_URL"] = "  http://user:pass@proxy.local:8080  "
        c1 = NSEClient()
        assert c1._proxy_url == "http://user:pass@proxy.local:8080"
        assert captured_kwargs[-1]["proxy"] == "http://user:pass@proxy.local:8080"

        os.environ["NSE_PROXY_URL"] = "   "
        c2 = NSEClient()
        assert c2._proxy_url is None
        assert "proxy" not in captured_kwargs[-1]
    finally:
        nse_client.httpx.AsyncClient = orig_async_client
        if orig_env is None:
            os.environ.pop("NSE_PROXY_URL", None)
        else:
            os.environ["NSE_PROXY_URL"] = orig_env


def test_refresh_institutional_data_cooldown_and_force_retry():
    async def _run():
        orig_fetch_fii = main.nse.fetch_fii_dii_cash
        orig_fetch_deals = main.nse.fetch_large_deals
        orig_latest = dict(main.latest_institutional)
        orig_blocked_until = main.institutional_blocked_until
        orig_history_path = main.FII_DII_HISTORY_PATH

        saved_row = [
            {
                "date": "2026-12-04",
                "fii_buy": 12452.48,
                "fii_sell": 12908.79,
                "fii_net": -456.31,
                "dii_buy": 16147.01,
                "dii_sell": 15403.82,
                "dii_net": 743.19,
                "total_buy": 28599.49,
                "total_sell": 28312.61,
                "total_net": 286.88,
                "source": "NSE",
            }
        ]

        with tempfile.TemporaryDirectory() as tmpdir:
            hist_path = Path(tmpdir) / "fii_dii_history.json"
            hist_path.write_text(json.dumps(saved_row), encoding="utf-8")
            main.FII_DII_HISTORY_PATH = hist_path
            main.institutional_blocked_until = 0.0

            calls = {"fii": 0, "deals": 0, "mode": "block"}

            async def _mock_fii():
                calls["fii"] += 1
                if calls["mode"] == "block":
                    raise _http_status_error(403, "https://www.nseindia.com/api/fiidiiTradeReact")
                return [
                    {"category": "FII/FPI", "date": "05-Dec-2026", "buyValue": "10000", "sellValue": "9000"},
                    {"category": "DII", "date": "05-Dec-2026", "buyValue": "11000", "sellValue": "10500"},
                ]

            async def _mock_deals(_symbols):
                calls["deals"] += 1
                return {"bulk_deals": [{"symbol": "TCS"}], "block_deals": []}

            main.nse.fetch_fii_dii_cash = _mock_fii
            main.nse.fetch_large_deals = _mock_deals

            try:
                # 1. Initial 403 skips fetch_large_deals, preserves history, sets cooldown
                res1 = await main.refresh_institutional_data(force=False)
                assert calls["fii"] == 1
                assert calls["deals"] == 0
                assert res1["error"] is not None
                assert "403" in res1["error"]
                assert "developer.mozilla.org" not in res1["error"]
                assert len(res1["history"]) == 1
                assert res1["history"][0]["date"] == "2026-12-04"
                assert res1["totals"]["days"] == 1
                assert main.institutional_blocked_until > time.monotonic()

                # 2. Background poll (force=False) respects cooldown and does not hit NSE
                res2 = await main.refresh_institutional_data(force=False)
                assert calls["fii"] == 1
                assert calls["deals"] == 0
                assert len(res2["history"]) == 1
                assert res2["error"] == res1["error"]

                # 3. Manual retry (?refresh=true -> force=True) bypasses cooldown and clears block on success
                calls["mode"] = "ok"
                res3 = await main.get_institutional_summary(refresh=True)
                assert calls["fii"] == 2
                assert calls["deals"] == 1
                assert res3["error"] is None
                assert main.institutional_blocked_until == 0.0
                assert len(res3["history"]) == 2
                assert res3["bulk_deals"] == [{"symbol": "TCS"}]
            finally:
                main.nse.fetch_fii_dii_cash = orig_fetch_fii
                main.nse.fetch_large_deals = orig_fetch_deals
                main.latest_institutional = orig_latest
                main.institutional_blocked_until = orig_blocked_until
                main.FII_DII_HISTORY_PATH = orig_history_path

    asyncio.run(_run())


def _valiant_pair():
    """The 24 Dec 2026 DIVISLAB block pair: one Valiant entity bought
    exactly what another Valiant entity sold — same qty, price and day."""
    buy = nse_client.normalize_deal_record(
        {"clientName": "VALIANT CAPITAL MASTER FUND L P", "buySell": "BUY",
         "quantity": 68025, "tradePrice": 12888, "tradeDate": "2026-12-24"},
        kind="BLOCK", symbol="DIVISLAB")
    sell = nse_client.normalize_deal_record(
        {"clientName": "VALIANT MAURITIUS PARTNERS LIMITED", "buySell": "SELL",
         "quantity": 68025, "tradePrice": 12888, "tradeDate": "2026-12-24"},
        kind="BLOCK", symbol="DIVISLAB")
    assert buy is not None and sell is not None
    return buy, sell


def test_matched_block_pair_flagged_as_transfer():
    buy, sell = _valiant_pair()
    marked = nse_client.mark_transfer_pairs(nse_client.dedupe_deals([buy, sell]))
    assert len(marked) == 2
    assert all(d.get("is_transfer") is True for d in marked)
    assert all(d.get("transfer_note") for d in marked)


def test_unmatched_deals_not_flagged():
    buy, sell = _valiant_pair()
    other = nse_client.normalize_deal_record(
        {"clientName": "Some Other Fund", "buySell": "BUY",
         "quantity": 10000, "tradePrice": 12888, "tradeDate": "2026-12-24"},
        kind="BLOCK", symbol="DIVISLAB")
    marked = nse_client.mark_transfer_pairs(nse_client.dedupe_deals([buy, sell, other]))
    by_client = {d["client"]: d for d in marked}
    assert by_client["VALIANT CAPITAL MASTER FUND L P"]["is_transfer"] is True
    assert by_client["VALIANT MAURITIUS PARTNERS LIMITED"]["is_transfer"] is True
    assert by_client["Some Other Fund"].get("is_transfer") is not True


def test_same_qty_different_price_not_a_transfer():
    buy, sell = _valiant_pair()
    sell["price"] = 12900.0  # different price => not a matched pair
    marked = nse_client.mark_transfer_pairs([buy, sell])
    assert all(d.get("is_transfer") is not True for d in marked)


def test_deal_normalization_dedupe_and_persistence():
    norm_bulk = nse_client.normalize_deal_record(
        {
            "symbol": "RELIANCE",
            "date": "05-Dec-2026",
            "clientName": "Morgan Stanley Asia",
            "buySell": "BUY",
            "qty": "500,000",
            "watp": "1,400.00",
        },
        kind="BULK",
        source="NSE_LIVE",
    )
    assert norm_bulk is not None
    assert norm_bulk["date"] == "2026-12-05"
    assert norm_bulk["side"] == "BUY"
    assert norm_bulk["quantity"] == 500000
    assert norm_bulk["price"] == 1400.0
    assert norm_bulk["value_cr"] == 70.0

    norm_pit = nse_client.normalize_deal_record(
        {
            "symbol": "TCS",
            "acqfromDt": "01-Dec-2026",
            "acqName": "Promoter Trust",
            "personCategory": "Promoter Group",
            "tdpTransactionType": "Market Purchase",
            "secAcq": "10000",
            "secVal": "40000000",
            "afterAcqSharesPer": "12.345",
        },
        kind="INSIDER",
        source="NSE_ARCHIVE",
    )
    assert norm_pit is not None
    assert norm_pit["kind"] == "INSIDER"
    assert norm_pit["side"] == "BUY"
    assert norm_pit["value_cr"] == 4.0
    assert norm_pit["price"] == 4000.0
    assert norm_pit["pct_equity"] == 12.345

    deduped = nse_client.dedupe_deals([norm_bulk, dict(norm_bulk), norm_pit])
    assert len(deduped) == 2

    async def _run_hist():
        c = nse_client.NSEClient()
        orig_get = c._get_json

        async def _fake_get(url: str):
            if "bulk-deals" in url:
                return {"data": [{"BD_SYMBOL": "TCS", "BD_DT_DATE": "04-Dec-2026", "BD_CLIENT_NAME": "Fund A", "BD_BUY_SELL": "BUY", "BD_QTY_TRD": "1000", "BD_TP_WATP": "4000"}]}
            if "block-deals" in url:
                return {"data": []}
            if "corporates-pit" in url:
                return {"data": [{"symbol": "TCS", "acqfromDt": "03-Dec-2026", "acqName": "Director X", "personCategory": "Director", "tdpTransactionType": "Sale", "secAcq": "500", "secVal": "2000000"}]}
            if "corporate-sast-reg29" in url:
                return {"data": [{"symbol": "TCS", "timestamp": "02-Dec-2026", "acquirerName": "LIC", "acqSaleType": "Sale", "acqType": "Equity shares", "noOfShareAcq": None, "noOfShareSale": "5500", "totAftShare": "5.12"}]}
            return {}

        c._get_json = _fake_get
        try:
            hist = await c.fetch_historical_deals("TCS", days=180)
            corp = await c.fetch_insider_and_sast("TCS")
            assert len(hist["bulk_deals"]) == 1
            assert hist["bulk_deals"][0]["client"] == "Fund A"
            assert len(corp["insider_deals"]) == 1
            assert corp["insider_deals"][0]["side"] == "SELL"
            assert len(corp["sast_deals"]) == 1
            assert corp["sast_deals"][0]["side"] == "SELL"
            assert corp["sast_deals"][0]["quantity"] == 5500
            assert corp["sast_deals"][0]["pct_equity"] == 5.12
        finally:
            c._get_json = orig_get
            await c.close()

    asyncio.run(_run_hist())


def test_httpx_brotli_decoding():
    import brotli

    payload = b'{"ok": true, "symbol": "INFY"}'
    compressed = brotli.compress(payload)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            request=request,
            content=compressed,
            headers={"Content-Encoding": "br", "Content-Type": "application/json"},
        )

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            resp = await client.get("https://example.test/api")
            assert resp.json() == {"ok": True, "symbol": "INFY"}

    asyncio.run(_run())


if __name__ == "__main__":
    test_format_nse_error_403_and_other_errors()
    test_browser_headers_complete()
    test_prime_cookies_fallback_to_warmup_url_on_403()
    test_nse_proxy_url_wiring()
    test_refresh_institutional_data_cooldown_and_force_retry()
    test_deal_normalization_dedupe_and_persistence()
    test_httpx_brotli_decoding()
    print("ALL NSE CLIENT TESTS PASSED")
