"""Async Yahoo Finance public chart fallback client for NSE indices & stocks."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote
import httpx

IST = timezone(timedelta(hours=5, minutes=30))
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=5d"


def _extract_prev_close_from_bars(result: Dict[str, Any], meta: Dict[str, Any]) -> Optional[float]:
    """Derive prior session close from 5d daily bars when meta previousClose is absent."""
    timestamps = result.get("timestamp") or []
    quotes = (result.get("indicators", {}).get("quote") or [{}])[0]
    closes = quotes.get("close") or []

    valid_bars = [
        (ts, float(cl))
        for ts, cl in zip(timestamps, closes)
        if ts is not None and cl is not None
    ]
    if not valid_bars:
        return None

    market_ts = meta.get("regularMarketTime")
    last_bar_date = datetime.fromtimestamp(valid_bars[-1][0], tz=IST).date()
    if market_ts is not None:
        market_date = datetime.fromtimestamp(market_ts, tz=IST).date()
        if last_bar_date < market_date:
            return valid_bars[-1][1]

    if len(valid_bars) >= 2:
        return valid_bars[-2][1]
    return valid_bars[-1][1]


class YahooFinanceClient:
    """Fetches NSE index and stock quotes from Yahoo Finance when NSE direct polling is blocked."""

    def __init__(self, concurrency: int = 15) -> None:
        self._client = httpx.AsyncClient(
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "application/json",
            },
            timeout=10.0,
            follow_redirects=True,
        )
        self._sem = asyncio.Semaphore(concurrency)

    async def _fetch_one(self, ticker_symbol: str, out_symbol: str) -> Optional[Dict[str, Any]]:
        ticker = quote(ticker_symbol, safe="")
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
                result = results[0]
                meta = result.get("meta") or {}
                price = meta.get("regularMarketPrice")
                if price is None:
                    return None
                price_f = float(price)

                bar_prev = _extract_prev_close_from_bars(result, meta)
                if ticker_symbol.startswith("^"):
                    raw_prev = (
                        meta.get("regularMarketPreviousClose")
                        or bar_prev
                        or meta.get("previousClose")
                    )
                else:
                    raw_prev = (
                        meta.get("regularMarketPreviousClose")
                        or meta.get("previousClose")
                        or bar_prev
                    )
                prev_close = float(raw_prev) if raw_prev is not None else price_f

                day_low = float(meta.get("regularMarketDayLow") or price_f)
                day_high = float(meta.get("regularMarketDayHigh") or price_f)
                return {
                    "symbol": out_symbol,
                    "name": meta.get("shortName") or meta.get("longName") or out_symbol,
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

    async def _fetch_range_one(
        self,
        ticker_symbol: str,
        out_symbol: str,
        yahoo_range: str,
    ) -> Optional[Dict[str, Any]]:
        ticker = quote(ticker_symbol, safe="")
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range={yahoo_range}"
        async with self._sem:
            try:
                resp = await self._client.get(url)
                if resp.status_code != 200:
                    return None
                payload = resp.json()
                results = payload.get("chart", {}).get("result") or []
                if not results:
                    return None
                result = results[0]
                meta = result.get("meta") or {}
                q = (result.get("indicators", {}).get("quote") or [{}])[0]
                highs = q.get("high") or []
                lows = q.get("low") or []
                closes = q.get("close") or []
                vols = q.get("volume") or []

                bars = []
                for h, l, c, v in zip(highs, lows, closes, vols):
                    if c is None:
                        continue
                    cf = float(c)
                    hf = float(h) if h is not None else cf
                    lf = float(l) if l is not None else cf
                    vf = float(v) if v is not None else 0.0
                    bars.append((hf, lf, cf, vf))

                if not bars:
                    return None

                price_f = float(meta.get("regularMarketPrice") or bars[-1][2])
                start_close = float(meta.get("chartPreviousClose") or bars[0][2])
                period_high = max(b[0] for b in bars)
                period_low = min(b[1] for b in bars)
                total_vol = int(sum(b[3] for b in bars))

                cum_flow_inr = 0.0
                total_val_inr = 0.0
                for hf, lf, cf, vf in bars:
                    span = max(hf - lf, 0.01)
                    mfm = ((cf - lf) - (hf - cf)) / span
                    val_inr = cf * vf
                    total_val_inr += val_inr
                    cum_flow_inr += val_inr * mfm

                net_mfm = cum_flow_inr / total_val_inr if total_val_inr > 0 else 0.0
                return {
                    "symbol": out_symbol,
                    "name": meta.get("shortName") or meta.get("longName") or out_symbol,
                    "price": price_f,
                    "prev_close": start_close,
                    "day_low": period_low,
                    "day_high": period_high,
                    "w52_low": float(meta.get("fiftyTwoWeekLow") or period_low),
                    "w52_high": float(meta.get("fiftyTwoWeekHigh") or period_high),
                    "volume": total_vol,
                    "totalTradedValue": total_val_inr,
                    "est_flow_cr_override": round(cum_flow_inr / 1e7, 2),
                    "pressure_pct_override": min(100, max(8, round(abs(net_mfm) * 100))),
                }
            except Exception:
                return None

    async def fetch_range_quotes(
        self,
        ticker_to_symbol: Dict[str, str],
        yahoo_range: str,
    ) -> Dict[str, Dict[str, Any]]:
        """Fetch multi-day (5d / 1mo / 3mo) cumulative flow quotes keyed by Yahoo ticker."""
        items = list(ticker_to_symbol.items())
        tasks = [self._fetch_range_one(ticker, out_sym, yahoo_range) for ticker, out_sym in items]
        results = await asyncio.gather(*tasks)
        out: Dict[str, Dict[str, Any]] = {}
        for (ticker, _), quote_obj in zip(items, results):
            if quote_obj is not None:
                out[ticker] = quote_obj
        return out

    async def fetch_quotes_map(self, ticker_to_symbol: Dict[str, str]) -> Dict[str, Dict[str, Any]]:
        """Fetch quotes once per unique Yahoo ticker and return a map keyed by Yahoo ticker."""
        items = list(ticker_to_symbol.items())
        tasks = [self._fetch_one(ticker, out_sym) for ticker, out_sym in items]
        results = await asyncio.gather(*tasks)
        out: Dict[str, Dict[str, Any]] = {}
        for (ticker, _), quote_obj in zip(items, results):
            if quote_obj is not None:
                out[ticker] = quote_obj
        return out

    async def fetch_index_basket(
        self,
        index_ticker: str,
        index_symbol: str,
        symbols: Iterable[str],
    ) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for an index ticker and its constituent NSE symbols."""
        tasks = [self._fetch_one(index_ticker, index_symbol)]
        tasks.extend(self._fetch_one(f"{sym}.NS", sym) for sym in symbols)
        results = await asyncio.gather(*tasks)
        return [item for item in results if item is not None]

    async def fetch_nifty50(self, symbols: Iterable[str]) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for NIFTY 50 index (^NSEI) and its NSE symbols."""
        return await self.fetch_index_basket("^NSEI", "NIFTY 50", symbols)

    async def fetch_banknifty(self, symbols: Iterable[str]) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for BANK NIFTY index (^NSEBANK) and its NSE symbols."""
        return await self.fetch_index_basket("^NSEBANK", "NIFTY BANK", symbols)

    async def close(self) -> None:
        await self._client.aclose()
