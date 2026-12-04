"""FastAPI backend: NSE Nifty 50 poller (with Yahoo Finance fallback), WebSocket broadcaster, and EOD FII/DII."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Dict, List, Set

import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from flow_engine import INDICES_CONFIG, SECTOR_MAP, build_flow_snapshot
from nse_client import NSEClient
from yahoo_client import YahooFinanceClient

IST = timezone(timedelta(hours=5, minutes=30))

nse = NSEClient()
yahoo = YahooFinanceClient()
clients: Set[WebSocket] = set()
EMPTY_SNAPSHOT: Dict[str, Any] = {"market_status": "INITIALIZING", "breadth": {}, "top_sectors": [], "stocks": []}
index_snapshots: Dict[str, Dict[str, Any]] = {
    cfg["key"]: dict(EMPTY_SNAPSHOT) for cfg in INDICES_CONFIG
}
available_indices_meta = [{"key": cfg["key"], "label": cfg["label"]} for cfg in INDICES_CONFIG]
RANGE_MAP = {"5d": "5d", "1m": "1mo", "3m": "3mo"}
range_cache: Dict[tuple[str, str], tuple[float, Dict[str, Any]]] = {}
FII_DII_HISTORY_PATH = Path(__file__).parent / "fii_dii_history.json"


class FiiDiiEntryRequest(BaseModel):
    date: str
    fii_buy: float
    fii_sell: float
    dii_buy: float
    dii_sell: float


def _parse_num(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if not val:
        return 0.0
    return float(str(val).replace(",", "").strip() or 0.0)


def _normalize_date(raw_date: str) -> str:
    txt = (raw_date or "").strip()
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d-%B-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(txt, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return datetime.now(IST).strftime("%Y-%m-%d")


def _load_fii_dii_history() -> List[Dict[str, Any]]:
    if not FII_DII_HISTORY_PATH.exists():
        return []
    try:
        rows = json.loads(FII_DII_HISTORY_PATH.read_text(encoding="utf-8"))
        if isinstance(rows, list):
            return sorted(rows, key=lambda r: str(r.get("date", "")), reverse=True)
    except Exception:
        pass
    return []


def _save_fii_dii_history(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    ordered = sorted(rows, key=lambda r: str(r.get("date", "")), reverse=True)[:90]
    FII_DII_HISTORY_PATH.write_text(json.dumps(ordered, indent=2), encoding="utf-8")
    return ordered


def _upsert_fii_dii_entry(
    date_str: str,
    fii_buy: float,
    fii_sell: float,
    dii_buy: float,
    dii_sell: float,
    source: str = "MANUAL",
) -> List[Dict[str, Any]]:
    iso_date = _normalize_date(date_str)
    fii_net = round(fii_buy - fii_sell, 2)
    dii_net = round(dii_buy - dii_sell, 2)
    entry = {
        "date": iso_date,
        "fii_buy": round(fii_buy, 2),
        "fii_sell": round(fii_sell, 2),
        "fii_net": fii_net,
        "dii_buy": round(dii_buy, 2),
        "dii_sell": round(dii_sell, 2),
        "dii_net": dii_net,
        "total_buy": round(fii_buy + dii_buy, 2),
        "total_sell": round(fii_sell + dii_sell, 2),
        "total_net": round(fii_net + dii_net, 2),
        "source": source,
    }
    rows = [r for r in _load_fii_dii_history() if r.get("date") != iso_date]
    rows.append(entry)
    return _save_fii_dii_history(rows)


def _build_fii_dii_totals(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "days": len(rows),
        "fii_buy": round(sum(float(r.get("fii_buy", 0)) for r in rows), 2),
        "fii_sell": round(sum(float(r.get("fii_sell", 0)) for r in rows), 2),
        "fii_net": round(sum(float(r.get("fii_net", 0)) for r in rows), 2),
        "dii_buy": round(sum(float(r.get("dii_buy", 0)) for r in rows), 2),
        "dii_sell": round(sum(float(r.get("dii_sell", 0)) for r in rows), 2),
        "dii_net": round(sum(float(r.get("dii_net", 0)) for r in rows), 2),
        "total_buy": round(sum(float(r.get("total_buy", 0)) for r in rows), 2),
        "total_sell": round(sum(float(r.get("total_sell", 0)) for r in rows), 2),
        "total_net": round(sum(float(r.get("total_net", 0)) for r in rows), 2),
    }


def _record_nse_fii_dii(fii_dii_rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not fii_dii_rows:
        return _load_fii_dii_history()
    fii_row = next((r for r in fii_dii_rows if "FII" in str(r.get("category", "")).upper()), None)
    dii_row = next((r for r in fii_dii_rows if "DII" in str(r.get("category", "")).upper()), None)
    if not fii_row and not dii_row:
        return _load_fii_dii_history()
    raw_date = str((fii_row or dii_row or {}).get("date") or "")
    return _upsert_fii_dii_entry(
        date_str=raw_date,
        fii_buy=_parse_num(fii_row.get("buyValue") if fii_row else 0),
        fii_sell=_parse_num(fii_row.get("sellValue") if fii_row else 0),
        dii_buy=_parse_num(dii_row.get("buyValue") if dii_row else 0),
        dii_sell=_parse_num(dii_row.get("sellValue") if dii_row else 0),
        source="NSE",
    )


_initial_hist = _load_fii_dii_history()
latest_institutional: Dict[str, Any] = {
    "fii_dii_cash": [],
    "history": _initial_hist,
    "totals": _build_fii_dii_totals(_initial_hist),
    "bulk_deals": [],
    "block_deals": [],
    "updated_at_ist": None,
    "error": None,
}


def combined_snapshot_payload() -> Dict[str, Any]:
    primary = index_snapshots.get("NIFTY 50", dict(EMPTY_SNAPSHOT))
    return {
        **primary,
        "available_indices": available_indices_meta,
        "indices": index_snapshots,
    }


def is_market_hours() -> bool:
    now = datetime.now(IST)
    if now.weekday() >= 5:
        return False
    mins = now.hour * 60 + now.minute
    return (9 * 60 + 15) <= mins <= (15 * 60 + 30)


async def broadcast(payload: Dict[str, Any]) -> None:
    stale = []
    for ws in list(clients):
        try:
            await ws.send_json(payload)
        except Exception:
            stale.append(ws)
    for ws in stale:
        clients.discard(ws)


async def poll_nse_loop() -> None:
    nse_blocked_until = 0.0
    error_backoff = 15
    closed_snapshot_fetched = False
    unique_tickers: Dict[str, str] = {}
    for cfg in INDICES_CONFIG:
        unique_tickers[cfg["yahoo_ticker"]] = cfg["nse_name"]
        for sym in cfg["sectors"].keys():
            unique_tickers[f"{sym}.NS"] = sym

    while True:
        market_open = is_market_hours()
        if market_open:
            closed_snapshot_fetched = False
        elif closed_snapshot_fetched:
            await asyncio.sleep(60)
            continue

        raw_by_index: Dict[str, Any] = {}
        source = "NSE"
        now_mono = time.monotonic()

        if now_mono >= nse_blocked_until:
            try:
                results = await asyncio.gather(
                    *(nse.fetch_index(cfg["nse_name"]) for cfg in INDICES_CONFIG)
                )
                for cfg, rows in zip(INDICES_CONFIG, results):
                    raw_by_index[cfg["key"]] = rows
            except httpx.HTTPStatusError as exc:
                cooldown = 600 if exc.response.status_code == 403 else 60
                nse_blocked_until = now_mono + cooldown
                print(f"[NSE Poller] HTTP {exc.response.status_code}; switching to Yahoo Finance fallback for {cooldown}s.")
            except Exception as exc:
                nse_blocked_until = now_mono + 60
                print(f"[NSE Poller] error ({exc}); switching to Yahoo Finance fallback for 60s.")

        if not raw_by_index:
            source = "YAHOO_FINANCE"
            try:
                quotes = await yahoo.fetch_quotes_map(unique_tickers)
                for cfg in INDICES_CONFIG:
                    rows = []
                    idx_quote = quotes.get(cfg["yahoo_ticker"])
                    if idx_quote:
                        rows.append({**idx_quote, "symbol": cfg["nse_name"]})
                    for sym in cfg["sectors"].keys():
                        st_quote = quotes.get(f"{sym}.NS")
                        if st_quote:
                            rows.append(st_quote)
                    if rows:
                        raw_by_index[cfg["key"]] = rows
            except Exception as exc:
                print(f"[Yahoo Fallback] error: {exc}")

        if raw_by_index:
            market_open = is_market_hours()
            status = "LIVE" if market_open else "CLOSED"
            ts_ist = datetime.now(IST).isoformat(timespec="seconds")

            for cfg in INDICES_CONFIG:
                key = cfg["key"]
                rows = raw_by_index.get(key)
                if not rows:
                    continue
                snap = build_flow_snapshot(
                    rows,
                    market_status=status,
                    index_symbols=(cfg["nse_name"], key, cfg["yahoo_ticker"]),
                    index_label=key,
                    sector_map=cfg["sectors"],
                )
                snap["source"] = source
                snap["updated_at_ist"] = ts_ist
                index_snapshots[key] = snap

            await broadcast(combined_snapshot_payload())
            error_backoff = 15
            if not market_open:
                closed_snapshot_fetched = True
                print("[Poller] Market closed; fetched closing snapshot and paused live polling until next market open.")
            sleep_s = (6 if source == "NSE" else 20) if market_open else 60
            await asyncio.sleep(sleep_s)
        else:
            err_msg = "Unable to fetch Indian market index quotes from NSE or Yahoo Finance."
            for key in list(index_snapshots.keys()):
                index_snapshots[key] = {**index_snapshots[key], "error": err_msg}
            await broadcast(combined_snapshot_payload())
            await asyncio.sleep(error_backoff)
            error_backoff = min(error_backoff * 2, 120)


async def refresh_institutional_data() -> Dict[str, Any]:
    global latest_institutional
    nifty_set = set(SECTOR_MAP.keys())
    fii_dii = []
    deals = {"bulk_deals": [], "block_deals": []}
    errors = []

    try:
        fii_dii = await nse.fetch_fii_dii_cash()
    except Exception as exc:
        errors.append(f"FII/DII: {exc}")

    try:
        deals = await nse.fetch_large_deals(nifty_set)
    except Exception as exc:
        errors.append(f"Large deals: {exc}")

    if fii_dii or deals["bulk_deals"] or deals["block_deals"]:
        hist = _record_nse_fii_dii(fii_dii) if fii_dii else _load_fii_dii_history()
        latest_institutional = {
            "fii_dii_cash": fii_dii,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
            "bulk_deals": deals["bulk_deals"],
            "block_deals": deals["block_deals"],
            "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
            "error": "; ".join(errors) if errors else None,
        }
    elif errors:
        hist = _load_fii_dii_history()
        latest_institutional = {
            **latest_institutional,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
            "error": "; ".join(errors),
        }
        print(f"[Institutional Poller] transient error: {'; '.join(errors)}")
    return latest_institutional


async def poll_institutional_loop() -> None:
    while True:
        await refresh_institutional_data()
        await asyncio.sleep(900)  # Refresh every 15 minutes


@asynccontextmanager
async def lifespan(_: FastAPI):
    t1 = asyncio.create_task(poll_nse_loop())
    t2 = asyncio.create_task(poll_institutional_loop())
    try:
        yield
    finally:
        t1.cancel()
        t2.cancel()
        await nse.close()
        await yahoo.close()


app = FastAPI(title="Nifty 50 Follow the Money API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/snapshot")
async def get_snapshot(index: str = "ALL", range: str = "today") -> Dict[str, Any]:
    norm = index.strip().upper().replace("_", " ")
    if norm == "NIFTY BANK":
        norm = "BANK NIFTY"
    r_key = range.strip().lower()

    if r_key in RANGE_MAP:
        target_key = norm if norm in index_snapshots else "NIFTY 50"
        cfg = next((c for c in INDICES_CONFIG if c["key"] == target_key), INDICES_CONFIG[0])
        cache_key = (target_key, r_key)
        cached = range_cache.get(cache_key)
        if cached and (time.monotonic() - cached[0]) < 300:
            return cached[1]

        ticker_map: Dict[str, str] = {cfg["yahoo_ticker"]: cfg["nse_name"]}
        for sym in cfg["sectors"].keys():
            ticker_map[f"{sym}.NS"] = sym

        quotes = await yahoo.fetch_range_quotes(ticker_map, RANGE_MAP[r_key])
        rows = []
        if cfg["yahoo_ticker"] in quotes:
            rows.append({**quotes[cfg["yahoo_ticker"]], "symbol": cfg["nse_name"]})
        for sym in cfg["sectors"].keys():
            if f"{sym}.NS" in quotes:
                rows.append(quotes[f"{sym}.NS"])

        if rows:
            status = "LIVE" if is_market_hours() else "CLOSED"
            snap = build_flow_snapshot(
                rows,
                market_status=status,
                index_symbols=(cfg["nse_name"], target_key, cfg["yahoo_ticker"]),
                index_label=target_key,
                sector_map=cfg["sectors"],
            )
            snap["source"] = f"YAHOO_FINANCE ({r_key.upper()})"
            snap["range"] = r_key
            snap["updated_at_ist"] = datetime.now(IST).isoformat(timespec="seconds")
            range_cache[cache_key] = (time.monotonic(), snap)
            return snap
        return {
            **index_snapshots.get(target_key, dict(EMPTY_SNAPSHOT)),
            "range": r_key,
            "error": f"Unable to fetch {r_key} historical data.",
        }

    if norm in index_snapshots:
        return index_snapshots[norm]
    return combined_snapshot_payload()


@app.get("/api/institutional/summary")
async def get_institutional_summary(refresh: bool = False) -> Dict[str, Any]:
    if refresh:
        return await refresh_institutional_data()
    hist = _load_fii_dii_history()
    return {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
    }


@app.post("/api/institutional/fii-dii")
async def upsert_fii_dii_day(entry: FiiDiiEntryRequest) -> Dict[str, Any]:
    global latest_institutional
    hist = _upsert_fii_dii_entry(
        date_str=entry.date,
        fii_buy=entry.fii_buy,
        fii_sell=entry.fii_sell,
        dii_buy=entry.dii_buy,
        dii_sell=entry.dii_sell,
        source="MANUAL",
    )
    latest_institutional = {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
        "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
    }
    return latest_institutional


@app.delete("/api/institutional/fii-dii/{date_str}")
async def delete_fii_dii_day(date_str: str) -> Dict[str, Any]:
    global latest_institutional
    iso = _normalize_date(date_str)
    rows = [r for r in _load_fii_dii_history() if r.get("date") != iso]
    hist = _save_fii_dii_history(rows)
    latest_institutional = {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
    }
    return latest_institutional


@app.websocket("/ws/flow")
async def ws_flow(websocket: WebSocket) -> None:
    await websocket.accept()
    clients.add(websocket)
    try:
        await websocket.send_json(combined_snapshot_payload())
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        clients.discard(websocket)
