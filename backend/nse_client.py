"""Async NSE India public JSON & EOD institutional data client with cookie priming."""

from __future__ import annotations

import asyncio
import csv
import importlib.util
import io
import time
from datetime import datetime
from typing import Any, Dict, List
from urllib.parse import quote
import httpx

NSE_HOME = "https://www.nseindia.com"
NSE_INDEX_URL = "https://www.nseindia.com/api/equity-stockIndices?index={index}"
NSE_NIFTY50_URL = "https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%2050"
NSE_BANKNIFTY_URL = "https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%20BANK"
NSE_FIIDII_URL = "https://www.nseindia.com/api/fiidiiTradeReact"
NSE_LARGEDEALS_URL = "https://www.nseindia.com/api/snapshot-capital-market-largedeal"
NSE_PARTICIPANT_OI_URL = "https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{ddmmyyyy}.csv"

BASE_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}
HOME_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}
API_HEADERS = {
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.nseindia.com/market-data/live-equity-market",
}


class NSEClient:
    def __init__(self) -> None:
        has_h2 = importlib.util.find_spec("h2") is not None
        self._client = httpx.AsyncClient(
            headers=BASE_HEADERS,
            timeout=15.0,
            follow_redirects=True,
            http2=has_h2,
        )
        self._cookie_ts: float = 0.0
        self._cookie_lock = asyncio.Lock()

    async def prime_cookies(self, force: bool = False) -> None:
        async with self._cookie_lock:
            if not force and (time.time() - self._cookie_ts) < 600:
                return
            resp = await self._client.get(NSE_HOME, headers=HOME_HEADERS)
            resp.raise_for_status()
            self._cookie_ts = time.time()

    async def _get_json(self, url: str) -> Any:
        await self.prime_cookies()
        resp = await self._client.get(url, headers=API_HEADERS)
        if resp.status_code in (401, 403):
            await self.prime_cookies(force=True)
            resp = await self._client.get(url, headers=API_HEADERS)
        resp.raise_for_status()
        return resp.json()

    async def fetch_index(self, index_name: str) -> List[Dict[str, Any]]:
        url = NSE_INDEX_URL.format(index=quote(index_name, safe=""))
        payload = await self._get_json(url)
        return payload.get("data", [])

    async def fetch_nifty50(self) -> List[Dict[str, Any]]:
        return await self.fetch_index("NIFTY 50")

    async def fetch_banknifty(self) -> List[Dict[str, Any]]:
        return await self.fetch_index("NIFTY BANK")

    async def fetch_fii_dii_cash(self) -> List[Dict[str, Any]]:
        """Daily provisional FII/FPI and DII cash market buy/sell/net totals (INR Cr)."""
        return await self._get_json(NSE_FIIDII_URL)

    async def fetch_large_deals(self, nifty_symbols: set[str]) -> Dict[str, List[Dict[str, Any]]]:
        """Same-day post-close Bulk & Block Deals filtered to Nifty 50 symbols."""
        data = await self._get_json(NSE_LARGEDEALS_URL)
        bulk = [d for d in data.get("BULK_DEALS_DATA", []) if str(d.get("symbol", "")).upper() in nifty_symbols]
        block = [d for d in data.get("BLOCK_DEALS_DATA", []) if str(d.get("symbol", "")).upper() in nifty_symbols]
        return {"bulk_deals": bulk, "block_deals": block}

    async def fetch_participant_oi(self, date_obj: datetime) -> List[Dict[str, Any]]:
        """Parse NSE EOD participant-wise F&O Open Interest CSV (FII, DII, Pro, Client)."""
        url = NSE_PARTICIPANT_OI_URL.format(ddmmyyyy=date_obj.strftime("%d%m%Y"))
        resp = await self._client.get(url)
        resp.raise_for_status()
        lines = resp.text.splitlines()
        if len(lines) < 2:
            return []
        reader = csv.DictReader(io.StringIO("\n".join(lines[1:])))
        return [dict(row) for row in reader]

    async def close(self) -> None:
        await self._client.aclose()
