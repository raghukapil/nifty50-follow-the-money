"""FastAPI backend: NSE Nifty 50 poller (with Yahoo Finance fallback), WebSocket broadcaster, and EOD FII/DII."""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, Set

import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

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
latest_institutional: Dict[str, Any] = {"fii_dii_cash": [], "bulk_deals": [], "block_deals": [], "updated_at_ist": None}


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


async def poll_institutional_loop() -> None:
    global latest_institutional
    nifty_set = set(SECTOR_MAP.keys())
    while True:
        try:
            fii_dii = await nse.fetch_fii_dii_cash()
            deals = await nse.fetch_large_deals(nifty_set)
            latest_institutional = {
                "fii_dii_cash": fii_dii,
                "bulk_deals": deals["bulk_deals"],
                "block_deals": deals["block_deals"],
                "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
            }
        except Exception as exc:
            print(f"[Institutional Poller] transient error: {exc}")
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
async def get_snapshot(index: str = "ALL") -> Dict[str, Any]:
    norm = index.strip().upper().replace("_", " ")
    if norm in index_snapshots:
        return index_snapshots[norm]
    if norm == "NIFTY BANK":
        return index_snapshots.get("BANK NIFTY", combined_snapshot_payload())
    return combined_snapshot_payload()


@app.get("/api/institutional/summary")
async def get_institutional_summary() -> Dict[str, Any]:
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
