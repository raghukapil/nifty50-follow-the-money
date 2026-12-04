"""Async Yahoo Finance public chart fallback client for NSE Nifty 50 quotes."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote
import httpx

YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=1d"


class YahooFinanceClient:
    """Fetches Nifty 50 stock quotes from Yahoo Finance (.NS) when NSE direct polling is blocked."""

    def __init__(self, concurrency: int = 10) -> None:
        self._client = httpx.AsyncClient(
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "application/json",
            },
            timeout=10.0,
            follow_redirects=True,
        )
        self._sem = asyncio.Semaphore(concurrency)

    async def _fetch_one(self, symbol: str) -> Optional[Dict[str, Any]]:
        ticker = quote(f"{symbol}.NS", safe="")
        url = YAHOO_CHART_URL.format(ticker=ticker)
        async with self._sem:
            try:
                resp = await self._client.get(url)
                if resp.status_code != 200:
                    return None
                payload = resp.json()
                results = payload.get("chart", {}).get("result") or []
                if not results:
                    return None
                meta = results[0].get("meta") or {}
                price = meta.get("regularMarketPrice")
                if price is None:
                    return None
                price_f = float(price)
                prev_close = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price_f)
                day_low = float(meta.get("regularMarketDayLow") or price_f)
                day_high = float(meta.get("regularMarketDayHigh") or price_f)
                return {
                    "symbol": symbol,
                    "name": meta.get("shortName") or meta.get("longName") or symbol,
                    "price": price_f,
                    "prev_close": prev_close,
                    "day_low": day_low,
                    "day_high": day_high,
                    "w52_low": float(meta.get("fiftyTwoWeekLow") or day_low),
                    "w52_high": float(meta.get("fiftyTwoWeekHigh") or day_high),
                    "volume": int(meta.get("regularMarketVolume") or 0),
                }
            except Exception:
                return None

    async def fetch_nifty50(self, symbols: Iterable[str]) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for all provided NSE symbols."""
        tasks = [self._fetch_one(sym) for sym in symbols]
        results = await asyncio.gather(*tasks)
        return [item for item in results if item is not None]

    async def close(self) -> None:
        await self._client.aclose()
