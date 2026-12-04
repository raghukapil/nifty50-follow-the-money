"""FastAPI backend: 3-5s NSE Nifty 50 poller, WebSocket broadcaster, EOD FII/DII, and INDmoney MCP bridge."""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, Set

import httpx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from flow_engine import SECTOR_MAP, build_flow_snapshot
from indmoney_mcp_client import INDmoneyMCPBridge
from nse_client import NSEClient
from yahoo_client import YahooFinanceClient

IST = timezone(timedelta(hours=5, minutes=30))

nse = NSEClient()
yahoo = YahooFinanceClient()
indmcp = INDmoneyMCPBridge()
clients: Set[WebSocket] = set()
latest_snapshot: Dict[str, Any] = {"market_status": "INITIALIZING", "breadth": {}, "top_sectors": [], "stocks": []}
latest_institutional: Dict[str, Any] = {"fii_dii_cash": [], "bulk_deals": [], "block_deals": [], "updated_at_ist": None}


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
    global latest_snapshot
    nse_blocked_until = 0.0
    error_backoff = 15
    while True:
        raw = None
        source = "NSE"
        now_mono = time.monotonic()

        if now_mono >= nse_blocked_until:
            try:
                raw = await nse.fetch_nifty50()
            except httpx.HTTPStatusError as exc:
                cooldown = 600 if exc.response.status_code == 403 else 60
                nse_blocked_until = now_mono + cooldown
                print(f"[NSE Poller] HTTP {exc.response.status_code}; switching to Yahoo Finance fallback for {cooldown}s.")
            except Exception as exc:
                nse_blocked_until = now_mono + 60
                print(f"[NSE Poller] error ({exc}); switching to Yahoo Finance fallback for 60s.")

        if raw is None:
            source = "YAHOO_FINANCE"
            try:
                raw = await yahoo.fetch_nifty50(SECTOR_MAP.keys())
            except Exception as exc:
                print(f"[Yahoo Fallback] error: {exc}")
                raw = []

        if raw:
            status = "LIVE" if is_market_hours() else "CLOSED"
            snap = build_flow_snapshot(raw, market_status=status)
            snap["source"] = source
            snap["updated_at_ist"] = datetime.now(IST).isoformat(timespec="seconds")
            latest_snapshot = snap
            await broadcast(latest_snapshot)
            error_backoff = 15
            sleep_s = (4 if source == "NSE" else 15) if is_market_hours() else 60
            await asyncio.sleep(sleep_s)
        else:
            latest_snapshot = {
                **latest_snapshot,
                "error": "Unable to fetch Nifty 50 quotes from NSE or Yahoo Finance.",
            }
            await broadcast(latest_snapshot)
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
async def get_snapshot() -> Dict[str, Any]:
    return latest_snapshot


@app.get("/api/institutional/summary")
async def get_institutional_summary() -> Dict[str, Any]:
    active_proxy = None
    if indmcp.is_configured():
        try:
            active_proxy = await indmcp.fetch_most_active_proxy(limit=10)
        except Exception as exc:
            active_proxy = {"error": str(exc)}
    return {**latest_institutional, "most_active_proxy": active_proxy}


@app.get("/api/stock/{symbol}/detail")
async def get_stock_detail(symbol: str) -> Dict[str, Any]:
    if not indmcp.is_configured():
        return {"symbol": symbol.upper(), "note": "Set INDMCP_TOKEN to fetch live 5-level depth and intraday candles."}
    return await indmcp.fetch_stock_depth_and_candles(symbol)


@app.websocket("/ws/flow")
async def ws_flow(websocket: WebSocket) -> None:
    await websocket.accept()
    clients.add(websocket)
    try:
        await websocket.send_json(latest_snapshot)
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        clients.discard(websocket)
