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
NSE_HIST_BULK_URL = "https://www.nseindia.com/api/historicalOR/bulk-deals?from={from_date}&to={to_date}&symbol={symbol}"
NSE_HIST_BLOCK_URL = "https://www.nseindia.com/api/historicalOR/block-deals?from={from_date}&to={to_date}&symbol={symbol}"
NSE_EOD_BULK_CSV_URL = "https://nsearchives.nseindia.com/content/equities/bulk.csv"
NSE_EOD_BLOCK_CSV_URL = "https://nsearchives.nseindia.com/content/equities/block.csv"
NSE_PIT_URL = "https://www.nseindia.com/api/corporates-pit?index=equities&symbol={symbol}"
NSE_SAST_URL = "https://www.nseindia.com/api/corporate-sast-reg29?index=equities&symbol={symbol}"
NSE_PARTICIPANT_OI_URL = "https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{ddmmyyyy}.csv"
NSE_QUOTE_EQUITY_URL = "https://www.nseindia.com/api/quote-equity?symbol={symbol}"
NSE_QUOTE_TRADE_INFO_URL = "https://www.nseindia.com/api/quote-equity?symbol={symbol}&section=trade_info"
NSE_CORP_ANNOUNCEMENTS_URL = "https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={symbol}"
NSE_CORP_INFO_URL = "https://www.nseindia.com/api/top-corp-info?symbol={symbol}&market=equities"
NSE_INTEGRATED_FILING_URL = "https://www.nseindia.com/api/NextApi/apiClient/GetQuoteApi?functionName=getIntegratedFilingData&symbol={symbol}"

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


def _pick_first(raw: Dict[str, Any], keys: tuple[str, ...]) -> Any:
    for key in keys:
        val = raw.get(key)
        if val is not None and str(val).strip() not in ("", "-", "NA", "N/A", "null"):
            return val
    return None


def _normalize_deal_date(raw_val: Any) -> str:
    txt = str(raw_val or "").strip()
    if not txt:
        return ""
    for candidate in (txt, txt.split("T")[0].strip(), txt.split("T")[0].split(" ")[0].strip()):
        for fmt in (
            "%Y-%m-%d",
            "%d-%b-%Y",
            "%d-%B-%Y",
            "%d %b %Y",
            "%d %B %Y",
            "%d/%m/%Y",
            "%d-%m-%Y",
            "%d-%b-%y",
            "%d %b %y",
        ):
            try:
                return datetime.strptime(candidate, fmt).strftime("%Y-%m-%d")
            except ValueError:
                continue
    return txt


def _normalize_deal_side(raw_val: Any) -> str:
    txt = str(raw_val or "").strip().upper()
    if not txt:
        return "OTHER"
    if any(tok in txt for tok in ("BUY", "PURCHASE", "ACQUIS", "ALLOT", "ESOP")) or txt == "B":
        return "BUY"
    if any(tok in txt for tok in ("SELL", "SALE", "DISPOS")) or txt == "S":
        return "SELL"
    if any(tok in txt for tok in ("PLEDGE", "ENCUMB", "INVOC", "REVOKE")):
        return "PLEDGE"
    return "OTHER"


def normalize_deal_record(
    raw: Dict[str, Any],
    kind: str,
    symbol: Optional[str] = None,
    source: str = "NSE_LIVE",
) -> Optional[Dict[str, Any]]:
    """Normalize NSE bulk, block, PIT insider, and SAST rows into a unified deal record."""
    if not isinstance(raw, dict):
        return None

    sym = str(
        symbol
        or _pick_first(raw, ("symbol", "Symbol", "BD_SYMBOL", "BLK_SYMBOL", "company", "compSymbol"))
        or ""
    ).strip().upper()
    if not sym:
        return None

    date_iso = _normalize_deal_date(
        _pick_first(
            raw,
            (
                "date",
                "Date",
                "tradeDate",
                "trade_date",
                "BD_DT_DATE",
                "mTIMESTAMP",
                "acqfromDt",
                "acqtoDt",
                "timestamp",
                "intimDt",
                "date_of_intimation",
            ),
        )
    )
    client = str(
        _pick_first(
            raw,
            (
                "clientName",
                "Client Name",
                "client_name",
                "client",
                "BD_CLIENT_NAME",
                "acqName",
                "acquirerName",
                "personName",
                "name",
            ),
        )
        or "Undisclosed"
    ).strip()
    role = str(
        _pick_first(
            raw,
            (
                "role",
                "personCategory",
                "category",
                "acquirerType",
                "regType",
                "acquisitionMode",
                "acqMode",
                "tdpTransactionType",
                "remarks",
                "Remarks",
                "BD_REMARKS",
            ),
        )
        or (
            "Promoter"
            if str(raw.get("promoterType") or "").strip().upper() == "Y"
            else ("Institutional / Client" if kind in ("BULK", "BLOCK") else kind.title())
        )
    ).strip()

    raw_side = str(
        _pick_first(
            raw,
            (
                "buySell",
                "Buy/Sell",
                "buy_sell",
                "transactionType",
                "side",
                "BD_BUY_SELL",
                "tdpTransactionType",
                "acqSaleType",
                "acqMode",
                "acqType",
            ),
        )
        or ""
    ).strip()
    side = _normalize_deal_side(raw_side)

    qty_val = _to_float(
        _pick_first(
            raw,
            (
                "quantity",
                "qty",
                "Quantity Traded",
                "BD_QTY_TRD",
                "secAcq",
                "noOfShareAcq",
                "noOfShareSale",
                "totAcqShare",
                "totSaleShare",
                "noOfShares",
                "totalShareAcq",
            ),
        )
    )
    quantity = int(round(qty_val)) if qty_val is not None else None

    price_val = _to_float(
        _pick_first(
            raw,
            (
                "price",
                "tradePrice",
                "trade_price",
                "Trade Price / Wght. Avg. Price",
                "BD_TP_WATP",
                "watp",
                "avgPrice",
            ),
        )
    )
    price = round(price_val, 2) if price_val is not None else None

    sec_val = _to_float(_pick_first(raw, ("value_cr", "dealValueCr")))
    if sec_val is None:
        raw_val = _to_float(_pick_first(raw, ("secVal", "dealValue", "totalValue")))
        if raw_val is not None:
            sec_val = raw_val / 1e7
    if sec_val is None and quantity is not None and price is not None and quantity > 0 and price > 0:
        sec_val = (quantity * price) / 1e7
    if price is None and sec_val is not None and quantity and quantity > 0:
        price = round((sec_val * 1e7) / quantity, 2)
    value_cr = round(sec_val, 2) if sec_val is not None else None

    pct_eq = _to_float(
        _pick_first(
            raw,
            (
                "pct_equity",
                "afterAcqSharesPer",
                "secAcqPer",
                "totalShareSalePer",
                "totSaleShare",
                "totAftShare",
                "pctShares",
                "perShare",
            ),
        )
    )
    pct_equity = round(pct_eq, 3) if pct_eq is not None else None

    pre_eq = _to_float(_pick_first(raw, ("befAcqSharesPer", "pre_holding_pct")))
    post_eq = _to_float(_pick_first(raw, ("afterAcqSharesPer", "totAftShare", "post_holding_pct")))
    intim_dt = _normalize_deal_date(_pick_first(raw, ("intimDt", "intim_date")))
    sec_type = _pick_first(raw, ("secType", "acqType", "securitiesTypePost", "sec_type"))
    filing_url = _pick_first(raw, ("xbrl", "attachement", "attachment", "filing_url"))

    return {
        "kind": kind,
        "symbol": sym,
        "date": date_iso,
        "client": client,
        "clientName": client,
        "role": role,
        "side": side,
        "buySell": raw_side or side,
        "quantity": quantity,
        "price": price,
        "value_cr": value_cr,
        "pct_equity": pct_equity,
        "pre_holding_pct": round(pre_eq, 3) if pre_eq is not None else None,
        "post_holding_pct": round(post_eq, 3) if post_eq is not None else None,
        "intim_date": intim_dt or None,
        "sec_type": str(sec_type).strip() if sec_type else None,
        "filing_url": str(filing_url).strip() if filing_url else None,
        "source": source,
    }


def dedupe_deals(deals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Deduplicate normalized deal records and sort newest-first."""
    seen: set[tuple[Any, ...]] = set()
    unique: List[Dict[str, Any]] = []
    for item in deals:
        if not isinstance(item, dict):
            continue
        sym = str(item.get("symbol") or "").upper()
        kind = str(item.get("kind") or "BULK").upper()
        date_str = str(item.get("date") or item.get("tradeDate") or "")
        client = str(item.get("client") or item.get("clientName") or "").strip().upper()
        side = str(item.get("side") or item.get("buySell") or "").strip().upper()
        qty = item.get("quantity") or item.get("qty") or 0
        px = item.get("price") or item.get("tradePrice") or 0
        try:
            qty_k = int(float(str(qty).replace(",", ""))) if qty else 0
        except ValueError:
            qty_k = 0
        try:
            px_k = round(float(str(px).replace(",", "")), 2) if px else 0.0
        except ValueError:
            px_k = 0.0
        key = (kind, date_str, sym, client, side, qty_k, px_k)
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    unique.sort(key=lambda d: str(d.get("date") or d.get("tradeDate") or ""), reverse=True)
    return unique


def mark_transfer_pairs(deals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Flag matched buy/sell pairs as inter-fund transfers, not net flow.

    A bulk/block deal pair is a transfer when the same symbol, kind and
    trade date has a BUY and a SELL for the *same quantity at the same
    price* (e.g. one Valiant entity buying exactly what another Valiant
    entity sold). The shares only changed hands between related entities,
    so the pair adds no net institutional buying or selling. Both legs are
    kept visible but marked ``is_transfer=True`` so flow sums can exclude
    them; ``transfer_note`` explains why on the UI.
    """
    groups: Dict[Tuple[Any, ...], List[Dict[str, Any]]] = {}
    for item in deals:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "BULK").upper()
        sym = str(item.get("symbol") or "").upper()
        date_str = str(item.get("date") or item.get("tradeDate") or "")
        try:
            qty_k = int(float(str(item.get("quantity") or item.get("qty") or 0).replace(",", "")))
        except (TypeError, ValueError):
            qty_k = 0
        try:
            px_k = round(float(str(item.get("price") or item.get("tradePrice") or 0).replace(",", "")), 2)
        except (TypeError, ValueError):
            px_k = 0.0
        if not sym or not date_str or qty_k <= 0 or px_k <= 0:
            continue
        groups.setdefault((kind, sym, date_str, qty_k, px_k), []).append(item)

    for members in groups.values():
        buys = [d for d in members if str(d.get("side") or "").upper() == "BUY"]
        sells = [d for d in members if str(d.get("side") or "").upper() == "SELL"]
        for buy, sell in zip(buys, sells):
            for leg in (buy, sell):
                leg["is_transfer"] = True
                leg["transfer_note"] = (
                    "Matched buy/sell pair (same qty & price, same day) — "
                    "likely an inter-fund transfer, not net buying/selling."
                )
    return deals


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
        """Same-day post-close Bulk & Block Deals filtered to tracked symbols."""
        data = await self._get_json(NSE_LARGEDEALS_URL)
        bulk: List[Dict[str, Any]] = []
        for raw in data.get("BULK_DEALS_DATA", []):
            if str(raw.get("symbol", "")).upper() in nifty_symbols:
                norm = normalize_deal_record(raw, kind="BULK", source="NSE_LIVE")
                if norm:
                    bulk.append({**raw, **norm})
        block: List[Dict[str, Any]] = []
        for raw in data.get("BLOCK_DEALS_DATA", []):
            if str(raw.get("symbol", "")).upper() in nifty_symbols:
                norm = normalize_deal_record(raw, kind="BLOCK", source="NSE_LIVE")
                if norm:
                    block.append({**raw, **norm})
        return {"bulk_deals": dedupe_deals(bulk), "block_deals": dedupe_deals(block)}

    async def fetch_historical_deals(self, symbol: str, days: int = 180) -> Dict[str, List[Dict[str, Any]]]:
        """Fetch historical Bulk & Block Deals for a symbol from NSE archive endpoints; never raises."""
        sym = symbol.strip().upper()
        sym_q = quote(sym, safe="")
        now_ist = datetime.now(IST)
        from_str = (now_ist - timedelta(days=max(1, days))).strftime("%d-%m-%Y")
        to_str = now_ist.strftime("%d-%m-%Y")
        bulk_url = NSE_HIST_BULK_URL.format(from_date=from_str, to_date=to_str, symbol=sym_q)
        block_url = NSE_HIST_BLOCK_URL.format(from_date=from_str, to_date=to_str, symbol=sym_q)

        bulk_res, block_res = await asyncio.gather(
            self._get_json(bulk_url),
            self._get_json(block_url),
            return_exceptions=True,
        )

        def _extract_rows(payload: Any, kind: str) -> List[Dict[str, Any]]:
            if isinstance(payload, Exception) or payload is None:
                return []
            rows = payload.get("data", []) if isinstance(payload, dict) else payload
            if not isinstance(rows, list):
                return []
            out: List[Dict[str, Any]] = []
            for item in rows:
                norm = normalize_deal_record(item, kind=kind, symbol=sym, source="NSE_ARCHIVE")
                if norm:
                    out.append(norm)
            return dedupe_deals(out)

        bulk_rows = _extract_rows(bulk_res, "BULK")
        block_rows = _extract_rows(block_res, "BLOCK")

        if not bulk_rows or not block_rows:
            csv_tasks = []
            if not bulk_rows:
                csv_tasks.append(("BULK", self._client.get(NSE_EOD_BULK_CSV_URL)))
            if not block_rows:
                csv_tasks.append(("BLOCK", self._client.get(NSE_EOD_BLOCK_CSV_URL)))
            csv_results = await asyncio.gather(*(t[1] for t in csv_tasks), return_exceptions=True)
            for (kind, _), resp in zip(csv_tasks, csv_results):
                if isinstance(resp, Exception) or resp.status_code != 200:
                    continue
                parsed: List[Dict[str, Any]] = []
                for row in csv.DictReader(io.StringIO(resp.text)):
                    clean = {str(k).strip(): str(v).strip() for k, v in row.items() if k is not None}
                    row_sym = str(clean.get("Symbol") or "").strip().upper()
                    if row_sym != sym:
                        continue
                    norm = normalize_deal_record(clean, kind=kind, symbol=sym, source="NSE_ARCHIVE")
                    if norm:
                        parsed.append(norm)
                if kind == "BULK" and parsed:
                    bulk_rows = dedupe_deals(parsed)
                elif kind == "BLOCK" and parsed:
                    block_rows = dedupe_deals(parsed)

        return {
            "bulk_deals": bulk_rows,
            "block_deals": block_rows,
        }

    async def fetch_insider_and_sast(self, symbol: str) -> Dict[str, List[Dict[str, Any]]]:
        """Fetch NSE PIT Insider Trading and SAST Reg 29 disclosures for a symbol; never raises."""
        sym = symbol.strip().upper()
        sym_q = quote(sym, safe="")
        pit_res, sast_res = await asyncio.gather(
            self._get_json(NSE_PIT_URL.format(symbol=sym_q)),
            self._get_json(NSE_SAST_URL.format(symbol=sym_q)),
            return_exceptions=True,
        )

        def _extract_rows(payload: Any, kind: str) -> List[Dict[str, Any]]:
            if isinstance(payload, Exception) or payload is None:
                return []
            rows = payload.get("data", []) if isinstance(payload, dict) else payload
            if not isinstance(rows, list):
                return []
            out: List[Dict[str, Any]] = []
            for item in rows[:40]:
                norm = normalize_deal_record(item, kind=kind, symbol=sym, source="NSE_ARCHIVE")
                if norm:
                    out.append(norm)
            return dedupe_deals(out)

        return {
            "insider_deals": _extract_rows(pit_res, "INSIDER"),
            "sast_deals": _extract_rows(sast_res, "SAST"),
        }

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
        sh_history: List[Dict[str, Any]] = []
        if isinstance(corp_info_payload, dict):
            sh_patterns = corp_info_payload.get("shareholdings_patterns", {}).get("data") or []
            if isinstance(sh_patterns, list) and sh_patterns:
                for idx, row in enumerate(sh_patterns[:5]):
                    if not isinstance(row, dict):
                        continue
                    snap: Dict[str, Any] = {
                        "period": str(
                            _pick_first(row, ("period", "date", "asOnDate", "quarter"))
                            or (f"Q-{idx}" if idx > 0 else "Latest")
                        ).strip()
                    }
                    for key, val in row.items():
                        kl = str(key).lower()
                        num = _to_float(val)
                        if num is None:
                            continue
                        if "promoter" in kl and "pledge" not in kl and "promoter_pct" not in snap:
                            snap["promoter_pct"] = round(num, 2)
                        elif "pledge" in kl and "pledge_pct" not in snap:
                            snap["pledge_pct"] = round(num, 2)
                        elif ("fii" in kl or "fpi" in kl) and "fii_pct" not in snap:
                            snap["fii_pct"] = round(num, 2)
                        elif "dii" in kl and "dii_pct" not in snap:
                            snap["dii_pct"] = round(num, 2)
                        elif ("public" in kl or "non" in kl) and "public_pct" not in snap:
                            snap["public_pct"] = round(num, 2)
                    if any(k in snap for k in ("promoter_pct", "fii_pct", "dii_pct", "public_pct")):
                        sh_history.append(snap)
                if sh_history:
                    latest = sh_history[0]
                    for field in ("promoter_pct", "pledge_pct", "fii_pct", "dii_pct"):
                        if field in latest:
                            out[field] = latest[field]
        out["shareholding_history"] = sh_history

        alerts: List[Dict[str, str]] = []
        announcements: List[Dict[str, str]] = []
        if isinstance(announcements_payload, list):
            for item in announcements_payload[:25]:
                if not isinstance(item, dict):
                    continue
                subj = str(item.get("subject") or item.get("desc") or "").strip()
                details = str(item.get("attchmntText") or "").strip()
                dt_raw = str(item.get("an_dt") or item.get("dt") or "")
                attach = str(item.get("attchmntFile") or "").strip()
                haystack = f"{subj} {details}".lower()
                matched = next((kw for kw in GOVERNANCE_RED_FLAG_KEYWORDS if kw in haystack), None)
                if matched:
                    alerts.append({
                        "date": dt_raw,
                        "subject": subj[:140],
                        "keyword": matched,
                        "severity": "HIGH",
                    })
                if subj and len(announcements) < 12:
                    if matched:
                        cat = "Governance"
                    elif any(k in haystack for k in ("result", "financial", "quarter", "outcome of board")):
                        cat = "Results"
                    elif any(k in haystack for k in ("dividend", "split", "bonus", "buyback")):
                        cat = "Dividend / Action"
                    elif any(k in haystack for k in ("order", "contract", "acqui", "merger", "agreement", "award")):
                        cat = "Order / Deal"
                    else:
                        cat = "Corporate"
                    announcements.append({
                        "date": _normalize_deal_date(dt_raw) or dt_raw,
                        "subject": subj[:160],
                        "detail": details[:180],
                        "category": cat,
                        "attachment": attach,
                    })
        out["governance_alerts"] = alerts
        out["corporate_announcements"] = announcements
        return out

    @staticmethod
    def _parse_quarterly_results(payload: Any) -> List[Dict[str, Any]]:
        if not isinstance(payload, list):
            return []
        by_q: Dict[str, Dict[str, Any]] = {}
        for row in payload:
            if not isinstance(row, dict):
                continue
            q_raw = str(row.get("gfrQuaterEnded") or "").strip()
            if not q_raw:
                continue
            kind = str(row.get("gfrConsolidated") or "").strip()
            inc = _to_float(row.get("gfrTotalIncome"))
            pbt = _to_float(row.get("gfrProBefTax"))
            pat = _to_float(row.get("gfrNetProLoss"))
            eps = _to_float(row.get("gfrErnPerShare"))
            cur = by_q.get(q_raw)
            if cur is None or (kind == "Consolidated" and cur.get("kind") != "Consolidated" and pat is not None):
                iso = _normalize_deal_date(q_raw)
                label = q_raw
                try:
                    label = datetime.strptime(iso, "%Y-%m-%d").strftime("%b %y")
                except ValueError:
                    pass
                by_q[q_raw] = {
                    "date": iso,
                    "label": label,
                    "kind": kind,
                    "income_cr": round(inc / 100.0, 2) if inc is not None else None,
                    "pbt_cr": round(pbt / 100.0, 2) if pbt is not None else None,
                    "profit_cr": round(pat / 100.0, 2) if pat is not None else None,
                    "eps": round(eps, 2) if eps is not None else None,
                }
        ordered = sorted(by_q.values(), key=lambda x: str(x.get("date") or ""))
        return ordered[-8:]

    async def fetch_stock_trade_and_corp_info(self, symbol: str) -> Dict[str, Any]:
        """Fetch NSE delivery %, symbol P/E, shareholding history, announcements, and quarterly results."""
        sym = quote(symbol.strip().upper(), safe="")
        try:
            q_res, t_res, a_res, c_res, f_res = await asyncio.gather(
                self._get_json(NSE_QUOTE_EQUITY_URL.format(symbol=sym)),
                self._get_json(NSE_QUOTE_TRADE_INFO_URL.format(symbol=sym)),
                self._get_json(NSE_CORP_ANNOUNCEMENTS_URL.format(symbol=sym)),
                self._get_json(NSE_CORP_INFO_URL.format(symbol=sym)),
                self._get_json(NSE_INTEGRATED_FILING_URL.format(symbol=sym)),
                return_exceptions=True,
            )
            parsed = self._parse_trade_and_corp_info(
                None if isinstance(q_res, Exception) else q_res,
                None if isinstance(t_res, Exception) else t_res,
                None if isinstance(a_res, Exception) else a_res,
                None if isinstance(c_res, Exception) else c_res,
            )
            parsed["quarterly_results"] = (
                [] if isinstance(f_res, Exception) else self._parse_quarterly_results(f_res)
            )
            return parsed
        except Exception:
            return {}

    async def close(self) -> None:
        await self._client.aclose()
