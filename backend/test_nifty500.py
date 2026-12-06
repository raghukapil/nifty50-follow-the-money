"""Unit tests for Nifty 500 broad index polling, on-demand snapshot fetching, and pool limits."""

import asyncio
import sys
import time
from pathlib import Path
from typing import Any, Dict, List

import httpx

BACKEND_DIR = str(Path(__file__).resolve().parent)
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import main
from yahoo_client import YahooFinanceClient


NIFTY500_TEST_CFG: Dict[str, Any] = {
    "key": "NIFTY 500",
    "label": "Nifty 500",
    "nse_name": "NIFTY 500",
    "yahoo_ticker": "^CRSLDX",
    "broad": True,
    "sectors": {
        "RELIANCE": "ENERGY",
        "TCS": "IT",
        "HDFCBANK": "BANK",
        "MIDCAPEXTRA1": "CAPITAL GOODS",
        "MIDCAPEXTRA2": "CHEMICALS",
    },
}


class _MainStateGuard:
    """Save and restore global state on `main` across mocked tests."""

    def __init__(self, ensure_nifty500: bool = True) -> None:
        self.ensure_nifty500 = ensure_nifty500

    def __enter__(self) -> Dict[str, Any]:
        self.orig_indices_config = list(main.INDICES_CONFIG)
        self.orig_index_snapshots = {k: dict(v) for k, v in main.index_snapshots.items()}
        self.orig_nse_blocked_until = main.nse_blocked_until
        self.orig_broad_active_until = dict(main.broad_active_until)
        self.orig_broad_full_fetched_at = dict(main.broad_full_fetched_at)
        self.orig_broad_is_partial = dict(main.broad_is_partial)
        self.orig_range_cache = dict(main.range_cache)
        self.orig_fetch_index = main.nse.fetch_index
        self.orig_fetch_quotes_map = main.yahoo.fetch_quotes_map
        self.orig_fetch_range_quotes = main.yahoo.fetch_range_quotes

        cfg = next((c for c in main.INDICES_CONFIG if c["key"] == "NIFTY 500"), None)
        if self.ensure_nifty500 and cfg is None:
            main.INDICES_CONFIG = [*main.INDICES_CONFIG, NIFTY500_TEST_CFG]
            cfg = NIFTY500_TEST_CFG
        elif cfg is None:
            cfg = NIFTY500_TEST_CFG

        main.index_snapshots = {c["key"]: dict(main.EMPTY_SNAPSHOT) for c in main.INDICES_CONFIG}
        main.nse_blocked_until = 0.0
        main.broad_active_until.clear()
        main.broad_full_fetched_at.clear()
        main.broad_is_partial.clear()
        main.range_cache.clear()
        return cfg

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        main.INDICES_CONFIG = self.orig_indices_config
        main.index_snapshots = self.orig_index_snapshots
        main.nse_blocked_until = self.orig_nse_blocked_until
        main.broad_active_until.clear()
        main.broad_active_until.update(self.orig_broad_active_until)
        main.broad_full_fetched_at.clear()
        main.broad_full_fetched_at.update(self.orig_broad_full_fetched_at)
        main.broad_is_partial.clear()
        main.broad_is_partial.update(self.orig_broad_is_partial)
        main.range_cache.clear()
        main.range_cache.update(self.orig_range_cache)
        main.nse.fetch_index = self.orig_fetch_index
        main.yahoo.fetch_quotes_map = self.orig_fetch_quotes_map
        main.yahoo.fetch_range_quotes = self.orig_fetch_range_quotes


def _make_nse_rows(index_name: str, symbols: List[str], base_price: float = 1000.0) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = [
        {
            "symbol": index_name,
            "lastPrice": 22500.0,
            "previousClose": 22350.0,
            "change": 150.0,
            "pChange": 0.67,
        }
    ]
    for i, sym in enumerate(symbols):
        p = base_price + i * 10.0
        rows.append({
            "symbol": sym,
            "lastPrice": p,
            "previousClose": p * 0.99,
            "dayLow": p * 0.985,
            "dayHigh": p * 1.005,
            "totalTradedVolume": 1_000_000 + i * 10_000,
        })
    return rows


def _make_yahoo_quote(out_sym: str, price: float) -> Dict[str, Any]:
    return {
        "symbol": out_sym,
        "name": out_sym,
        "price": price,
        "prev_close": price * 0.99,
        "day_low": price * 0.985,
        "day_high": price * 1.005,
        "w52_low": price * 0.8,
        "w52_high": price * 1.2,
        "volume": 1_500_000,
    }


def test_yahoo_client_pool_limits_and_concurrency() -> None:
    async def _run() -> None:
        client = YahooFinanceClient()
        try:
            assert client._sem._value == 20
            pool = client._client._transport._pool
            assert pool._max_connections == 30
            assert pool._max_keepalive_connections == 20
            assert pool._keepalive_expiry == 30.0
        finally:
            await client.close()

    asyncio.run(_run())


def test_get_snapshot_includes_nifty500_in_available_indices() -> None:
    async def _run() -> None:
        with _MainStateGuard(ensure_nifty500=True):
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                resp = await client.get("/api/snapshot")
                assert resp.status_code == 200
                payload = resp.json()
                keys = [item["key"] for item in payload["available_indices"]]
                assert "NIFTY 500" in keys
                assert "NIFTY 500" in payload["indices"]

    asyncio.run(_run())


def test_on_demand_nifty500_nse_and_yahoo_fallback() -> None:
    async def _run() -> None:
        with _MainStateGuard(ensure_nifty500=True) as cfg:
            sample_syms = list(cfg["sectors"].keys())[:5]
            calls = {"nse": 0, "yahoo": 0, "mode": "nse_ok"}

            async def fake_fetch_index(index_name: str) -> List[Dict[str, Any]]:
                calls["nse"] += 1
                if calls["mode"] == "nse_403":
                    req = httpx.Request("GET", f"https://www.nseindia.com/api/equity-stockIndices?index={index_name}")
                    raise httpx.HTTPStatusError("Forbidden", request=req, response=httpx.Response(403, request=req))
                return _make_nse_rows(index_name, sample_syms)

            async def fake_fetch_quotes_map(ticker_to_symbol: Dict[str, str]) -> Dict[str, Dict[str, Any]]:
                calls["yahoo"] += 1
                assert cfg["yahoo_ticker"] in ticker_to_symbol
                out: Dict[str, Dict[str, Any]] = {
                    cfg["yahoo_ticker"]: _make_yahoo_quote(cfg["nse_name"], 22600.0)
                }
                for sym in sample_syms:
                    ticker = f"{sym}.NS"
                    if ticker in ticker_to_symbol:
                        out[ticker] = _make_yahoo_quote(sym, 1200.0)
                return out

            main.nse.fetch_index = fake_fetch_index
            main.yahoo.fetch_quotes_map = fake_fetch_quotes_map

            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                # 1. Initial on-demand fetch uses NSE when unblocked
                r1 = await client.get("/api/snapshot?index=NIFTY%20500")
                assert r1.status_code == 200
                d1 = r1.json()
                assert calls["nse"] == 1
                assert calls["yahoo"] == 0
                assert d1["source"] == "NSE"
                assert d1["index"]["symbol"] == "NIFTY 500"
                assert len(d1["stocks"]) == len(sample_syms)
                assert main.broad_active_until["NIFTY 500"] > time.monotonic()

                # 2. Immediate repeat request uses cached snapshot without hitting NSE/Yahoo
                r2 = await client.get("/api/snapshot?index=NIFTY%20500")
                assert r2.status_code == 200
                assert calls["nse"] == 1
                assert calls["yahoo"] == 0

                # 3. Stale (>120s) + NSE 403 falls back cleanly to Yahoo ^CRSLDX
                main.broad_full_fetched_at["NIFTY 500"] = time.monotonic() - 200.0
                calls["mode"] = "nse_403"
                r3 = await client.get("/api/snapshot?index=NIFTY%20500")
                assert r3.status_code == 200
                d3 = r3.json()
                assert calls["nse"] == 2
                assert calls["yahoo"] == 1
                assert d3["source"] == "YAHOO_FINANCE"
                assert d3["index"]["symbol"] == "NIFTY 500"
                assert d3["index"]["price"] == 22600.0
                assert len(d3["stocks"]) == len(sample_syms)
                assert main.nse_blocked_until > time.monotonic()

                # 4. While NSE is in cooldown and snapshot is empty, NSE is skipped and Yahoo is used directly
                main.index_snapshots["NIFTY 500"] = dict(main.EMPTY_SNAPSHOT)
                main.broad_full_fetched_at.pop("NIFTY 500", None)
                r4 = await client.get("/api/snapshot?index=NIFTY%20500")
                assert r4.status_code == 200
                assert calls["nse"] == 2
                assert calls["yahoo"] == 2
                assert r4.json()["source"] == "YAHOO_FINANCE"

    asyncio.run(_run())


def test_poll_indices_cycle_broad_efficiency() -> None:
    async def _run() -> None:
        nifty50_cfg = {
            "key": "NIFTY 50",
            "label": "Nifty 50",
            "nse_name": "NIFTY 50",
            "yahoo_ticker": "^NSEI",
            "sectors": {"RELIANCE": "ENERGY", "TCS": "IT"},
        }
        broad_cfg = {
            "key": "NIFTY 500",
            "label": "Nifty 500",
            "nse_name": "NIFTY 500",
            "yahoo_ticker": "^CRSLDX",
            "broad": True,
            "sectors": {
                "RELIANCE": "ENERGY",
                "TCS": "IT",
                "BROADONLY1": "CHEMICALS",
                "BROADONLY2": "CAPITAL GOODS",
            },
        }
        with _MainStateGuard(ensure_nifty500=False):
            main.INDICES_CONFIG = [nifty50_cfg, broad_cfg]
            main.index_snapshots = {
                "NIFTY 50": dict(main.EMPTY_SNAPSHOT),
                "NIFTY 500": {"index": {"symbol": "NIFTY 500", "price": 22500.0}, "stocks": []},
            }
            main.nse_blocked_until = time.monotonic() + 600.0  # Simulate NSE in cooldown

            requested_tickers_history: List[Dict[str, str]] = []

            async def fake_fetch_quotes_map(ticker_to_symbol: Dict[str, str]) -> Dict[str, Dict[str, Any]]:
                requested_tickers_history.append(dict(ticker_to_symbol))
                out: Dict[str, Dict[str, Any]] = {}
                for ticker, sym in ticker_to_symbol.items():
                    out[ticker] = _make_yahoo_quote(sym, 22550.0 if ticker.startswith("^") else 1500.0)
                return out

            main.yahoo.fetch_quotes_map = fake_fetch_quotes_map

            # Inactive NIFTY 500 with existing initial index quote:
            # Must fetch ^CRSLDX + non-broad tickers, skip BROADONLY1/2, and reuse RELIANCE/TCS.
            raw_by_index, source_by_index, partial_keys = await main._fetch_indices_cycle()
            tickers_1 = requested_tickers_history[-1]
            assert "^CRSLDX" in tickers_1
            assert "RELIANCE.NS" in tickers_1
            assert "TCS.NS" in tickers_1
            assert "BROADONLY1.NS" not in tickers_1
            assert "BROADONLY2.NS" not in tickers_1
            assert "NIFTY 500" in partial_keys
            assert source_by_index["NIFTY 500"] == "YAHOO_FINANCE"
            n500_syms = {row["symbol"] for row in raw_by_index["NIFTY 500"]}
            assert {"NIFTY 500", "RELIANCE", "TCS"}.issubset(n500_syms)

            # Active NIFTY 500: must include broad-only constituents as well.
            main.broad_active_until["NIFTY 500"] = time.monotonic() + 300.0
            raw_by_index_2, _, partial_keys_2 = await main._fetch_indices_cycle()
            tickers_2 = requested_tickers_history[-1]
            assert "BROADONLY1.NS" in tickers_2
            assert "BROADONLY2.NS" in tickers_2
            assert "NIFTY 500" not in partial_keys_2
            n500_syms_2 = {row["symbol"] for row in raw_by_index_2["NIFTY 500"]}
            assert "BROADONLY1" in n500_syms_2

    asyncio.run(_run())


def test_nifty500_range_query_and_cache() -> None:
    async def _run() -> None:
        with _MainStateGuard(ensure_nifty500=True) as cfg:
            sample_syms = list(cfg["sectors"].keys())[:4]
            range_calls = {"count": 0}

            async def fake_fetch_range_quotes(
                ticker_to_symbol: Dict[str, str],
                yahoo_range: str,
            ) -> Dict[str, Dict[str, Any]]:
                range_calls["count"] += 1
                assert yahoo_range == "5d"
                assert cfg["yahoo_ticker"] in ticker_to_symbol
                out: Dict[str, Dict[str, Any]] = {
                    cfg["yahoo_ticker"]: _make_yahoo_quote(cfg["nse_name"], 22700.0)
                }
                for sym in sample_syms:
                    out[f"{sym}.NS"] = {
                        **_make_yahoo_quote(sym, 1300.0),
                        "totalTradedValue": 5e8,
                        "est_flow_cr_override": 12.5,
                        "pressure_pct_override": 45,
                    }
                return out

            main.yahoo.fetch_range_quotes = fake_fetch_range_quotes

            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                r1 = await client.get("/api/snapshot?index=NIFTY%20500&range=5d")
                assert r1.status_code == 200
                d1 = r1.json()
                assert range_calls["count"] == 1
                assert d1["range"] == "5d"
                assert d1["source"] == "YAHOO_FINANCE (5D)"
                assert d1["index"]["symbol"] == "NIFTY 500"
                assert len(d1["stocks"]) == len(sample_syms)

                # Second request hits range_cache
                r2 = await client.get("/api/snapshot?index=NIFTY%20500&range=5d")
                assert r2.status_code == 200
                assert range_calls["count"] == 1

    asyncio.run(_run())


if __name__ == "__main__":
    test_yahoo_client_pool_limits_and_concurrency()
    test_get_snapshot_includes_nifty500_in_available_indices()
    test_on_demand_nifty500_nse_and_yahoo_fallback()
    test_poll_indices_cycle_broad_efficiency()
    test_nifty500_range_query_and_cache()
    print("ALL NIFTY 500 BACKEND TESTS PASSED")
