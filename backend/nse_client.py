"""Async NSE India public JSON & EOD institutional data client with cookie priming."""

from __future__ import annotations

import asyncio
import csv
import importlib.util
import io
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote
import httpx

IST = timezone(timedelta(hours=5, minutes=30))
NSE_HOME = "https://www.nseindia.com"
NSE_WARMUP_URL = "https://www.nseindia.com/market-data/live-equity-market"
NSE_INDEX_URL = "https://www.nseindia.com/api/equity-stockIndices?index={index}"
NSE_NIFTY50_URL = "https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%2050"
NSE_BANKNIFTY_URL = "https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%20BANK"
NSE_FIIDII_URL = "https://www.nseindia.com/api/fiidiiTradeReact"
NSE_LARGEDEALS_URL = "https://www.nseindia.com/api/snapshot-capital-market-largedeal"
NSE_PARTICIPANT_OI_URL = "https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{ddmmyyyy}.csv"
NSE_QUOTE_EQUITY_URL = "https://www.nseindia.com/api/quote-equity?symbol={symbol}"
NSE_QUOTE_TRADE_INFO_URL = "https://www.nseindia.com/api/quote-equity?symbol={symbol}&section=trade_info"
NSE_CORP_ANNOUNCEMENTS_URL = "https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={symbol}"
NSE_CORP_INFO_URL = "https://www.nseindia.com/api/top-corp-info?symbol={symbol}&market=equities"

GOVERNANCE_RED_FLAG_KEYWORDS = (
    "auditor resignation",
    "resignation of auditor",
    "resignation of statutory auditor",
    "sebi order",
    "sebi penalty",
    "rbi restriction",
    "rbi penalty",
    "usfda",
    "import alert",
    "warning letter",
    "oai",
    "forensic audit",
    "loan default",
)


def _to_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    txt = str(val).replace(",", "").replace("%", "").strip()
    if not txt or txt in ("-", "NA", "N/A"):
        return None
    try:
        return float(txt)
    except ValueError:
        return None

def format_nse_error(exc: Exception) -> str:
    """Return a concise user-facing NSE error message without raw httpx docs links."""
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code if exc.response is not None else None
        if status in (401, 403):
            return (
                f"NSE blocked automated requests from this server IP (HTTP {status}). "
                "Showing saved/cached history; use '+ Log / Update Day' or configure NSE_PROXY_URL."
            )
        return f"NSE returned HTTP {status or 'error'}. Showing saved/cached data until the next refresh."
    if isinstance(exc, httpx.TimeoutException):
        return "NSE request timed out. Showing saved/cached data until the next refresh."
    if isinstance(exc, httpx.RequestError):
        return f"Unable to reach NSE ({type(exc).__name__}). Showing saved/cached data until the next refresh."
    detail = str(exc).strip() or type(exc).__name__
    return f"NSE refresh failed ({detail})."


BASE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
    "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    "Sec-Ch-Ua-Mobile": "?0",
    "Sec-Ch-Ua-Platform": '"Windows"',
}
HOME_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}
API_HEADERS = {
    "Accept": "application/json, text/plain, */*",
    "Origin": NSE_HOME,
    "Referer": NSE_WARMUP_URL,
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
}


class NSEClient:
    def __init__(self) -> None:
        has_h2 = importlib.util.find_spec("h2") is not None
        proxy_url = os.getenv("NSE_PROXY_URL", "").strip() or None
        client_kwargs: Dict[str, Any] = {
            "headers": BASE_HEADERS,
            "timeout": 15.0,
            "follow_redirects": True,
            "http2": has_h2,
        }
        if proxy_url:
            client_kwargs["proxy"] = proxy_url
        self._proxy_url = proxy_url
        self._client = httpx.AsyncClient(**client_kwargs)
        self._cookie_ts: float = 0.0
        self._cookie_lock = asyncio.Lock()

    async def prime_cookies(self, force: bool = False) -> None:
        async with self._cookie_lock:
            if not force and (time.time() - self._cookie_ts) < 600:
                return
            resp = await self._client.get(NSE_HOME, headers=HOME_HEADERS)
            if resp.status_code in (401, 403):
                warmup_headers = {
                    **HOME_HEADERS,
                    "Referer": f"{NSE_HOME}/",
                    "Sec-Fetch-Site": "same-origin",
                }
                resp = await self._client.get(NSE_WARMUP_URL, headers=warmup_headers)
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

    async def fetch_latest_participant_oi_summary(self, max_lookback_days: int = 5) -> Optional[Dict[str, Any]]:
        """Fetch latest available EOD F&O Participant OI CSV and summarize FII index futures positioning."""
        now_ist = datetime.now(IST)
        for offset in range(max_lookback_days + 2):
            dt = now_ist - timedelta(days=offset)
            if dt.weekday() >= 5:
                continue
            try:
                rows = await self.fetch_participant_oi(dt)
                if not rows:
                    continue
                for row in rows:
                    clean = {str(k).strip(): str(v).strip() for k, v in row.items() if k is not None}
                    client_type = clean.get("Client Type", "").upper()
                    if client_type == "FII":
                        long_fut = _to_float(clean.get("Future Index Long")) or 0.0
                        short_fut = _to_float(clean.get("Future Index Short")) or 0.0
                        total = long_fut + short_fut
                        if total <= 0:
                            return None
                        return {
                            "date": dt.strftime("%Y-%m-%d"),
                            "fii_fut_long": int(long_fut),
                            "fii_fut_short": int(short_fut),
                            "fii_fut_long_pct": round((long_fut / total) * 100.0, 2),
                        }
            except Exception:
                continue
        return None

    @staticmethod
    def _parse_trade_and_corp_info(
        quote_payload: Any,
        trade_payload: Any,
        announcements_payload: Any,
        corp_info_payload: Any = None,
    ) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if isinstance(trade_payload, dict):
            dp = trade_payload.get("securityWiseDP") or {}
            deliv_pct = _to_float(dp.get("deliveryToTradedQuantity"))
            if deliv_pct is not None:
                out["delivery_pct"] = round(deliv_pct, 2)
            deliv_qty = _to_float(dp.get("deliveryQuantity"))
            traded_qty = _to_float(dp.get("quantityTraded"))
            if deliv_qty is not None:
                out["delivery_qty"] = int(deliv_qty)
            if traded_qty is not None:
                out["traded_qty"] = int(traded_qty)

        if isinstance(quote_payload, dict):
            meta = quote_payload.get("metadata") or {}
            sym_pe = _to_float(meta.get("pdSymbolPe"))
            sec_pe = _to_float(meta.get("pdSectorPe"))
            if sym_pe is not None:
                out["symbol_pe"] = round(sym_pe, 2)
            if sec_pe is not None:
                out["sector_pe"] = round(sec_pe, 2)

        # Shareholding / pledge parsing from top-corp-info if available
        if isinstance(corp_info_payload, dict):
            sh_patterns = corp_info_payload.get("shareholdings_patterns", {}).get("data") or []
            if isinstance(sh_patterns, list) and sh_patterns:
                latest = sh_patterns[0] if isinstance(sh_patterns[0], dict) else {}
                for key, val in latest.items():
                    kl = str(key).lower()
                    num = _to_float(val)
                    if num is None:
                        continue
                    if "promoter" in kl and "pledge" not in kl and "promoter_pct" not in out:
                        out["promoter_pct"] = round(num, 2)
                    elif "pledge" in kl and "pledge_pct" not in out:
                        out["pledge_pct"] = round(num, 2)
                    elif ("fii" in kl or "fpi" in kl) and "fii_pct" not in out:
                        out["fii_pct"] = round(num, 2)
                    elif "dii" in kl and "dii_pct" not in out:
                        out["dii_pct"] = round(num, 2)

        alerts: List[Dict[str, str]] = []
        if isinstance(announcements_payload, list):
            for item in announcements_payload[:25]:
                if not isinstance(item, dict):
                    continue
                subj = str(item.get("subject") or item.get("desc") or "").strip()
                details = str(item.get("attchmntText") or "").strip()
                haystack = f"{subj} {details}".lower()
                matched = next((kw for kw in GOVERNANCE_RED_FLAG_KEYWORDS if kw in haystack), None)
                if matched:
                    alerts.append({
                        "date": str(item.get("an_dt") or item.get("dt") or ""),
                        "subject": subj[:140],
                        "keyword": matched,
                        "severity": "HIGH",
                    })
        out["governance_alerts"] = alerts
        return out

    async def fetch_stock_trade_and_corp_info(self, symbol: str) -> Dict[str, Any]:
        """Fetch NSE delivery %, symbol P/E, shareholding/pledge, and governance announcements; never raises."""
        sym = quote(symbol.strip().upper(), safe="")
        try:
            q_res, t_res, a_res, c_res = await asyncio.gather(
                self._get_json(NSE_QUOTE_EQUITY_URL.format(symbol=sym)),
                self._get_json(NSE_QUOTE_TRADE_INFO_URL.format(symbol=sym)),
                self._get_json(NSE_CORP_ANNOUNCEMENTS_URL.format(symbol=sym)),
                self._get_json(NSE_CORP_INFO_URL.format(symbol=sym)),
                return_exceptions=True,
            )
            return self._parse_trade_and_corp_info(
                None if isinstance(q_res, Exception) else q_res,
                None if isinstance(t_res, Exception) else t_res,
                None if isinstance(a_res, Exception) else a_res,
                None if isinstance(c_res, Exception) else c_res,
            )
        except Exception:
            return {}

    async def close(self) -> None:
        await self._client.aclose()
