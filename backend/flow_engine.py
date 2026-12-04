"""Deterministic Nifty 50 money-flow scoring and sector aggregation engine."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

SECTORS_PATH = Path(__file__).parent / "nifty50_sectors.json"
SECTOR_MAP: Dict[str, str] = json.loads(SECTORS_PATH.read_text(encoding="utf-8"))


def compute_stock_flow(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Compute intraday Money Flow Multiplier and signed estimated flow (INR Cr)."""
    symbol = str(raw.get("symbol", "")).upper().strip()
    price = float(raw.get("price") or raw.get("lastPrice") or 0.0)
    prev_close = float(raw.get("prev_close") or raw.get("previousClose") or price)
    day_low = float(raw.get("day_low") or raw.get("dayLow") or price)
    day_high = float(raw.get("day_high") or raw.get("dayHigh") or price)
    volume = float(raw.get("volume") or raw.get("totalTradedVolume") or 0.0)

    # NSE sometimes provides totalTradedValue in INR directly; fallback to price * volume
    raw_val = raw.get("totalTradedValue")
    traded_value_cr = float(raw_val) / 1e7 if raw_val else (price * volume) / 1e7

    change_pct = float(
        raw.get("change_pct")
        if raw.get("change_pct") is not None
        else raw.get("pChange")
        if raw.get("pChange") is not None
        else (((price - prev_close) / prev_close) * 100.0 if prev_close else 0.0)
    )

    span = max(day_high - day_low, 0.01)
    mfm = ((price - day_low) - (day_high - price)) / span
    est_flow_cr = traded_value_cr * mfm
    pressure_pct = min(100, max(8, round(abs(mfm) * 100)))

    return {
        "symbol": symbol,
        "name": raw.get("name") or raw.get("meta", {}).get("companyName") or symbol,
        "sector": raw.get("sector") or SECTOR_MAP.get(symbol, "OTHER"),
        "price": round(price, 2),
        "prev_close": round(prev_close, 2),
        "day_low": round(day_low, 2),
        "day_high": round(day_high, 2),
        "w52_low": round(float(raw.get("w52_low") or raw.get("yearLow") or day_low), 2),
        "w52_high": round(float(raw.get("w52_high") or raw.get("yearHigh") or day_high), 2),
        "change_pct": round(change_pct, 2),
        "volume": int(volume),
        "traded_value_cr": round(traded_value_cr, 2),
        "mfm": round(mfm, 4),
        "est_flow_cr": round(est_flow_cr, 2),
        "pressure_pct": pressure_pct,
        "direction": "INFLOW" if est_flow_cr >= 0 else "OUTFLOW",
    }


def build_flow_snapshot(raw_stocks: List[Dict[str, Any]], market_status: str = "LIVE") -> Dict[str, Any]:
    """Build complete market -> sectors -> stocks payload for WebSocket broadcast."""
    stocks = [compute_stock_flow(item) for item in raw_stocks if item.get("symbol") != "NIFTY 50"]

    sector_buckets: Dict[str, List[Dict[str, Any]]] = {}
    for st in stocks:
        sector_buckets.setdefault(st["sector"], []).append(st)

    sectors = []
    for name, items in sector_buckets.items():
        net_flow = sum(x["est_flow_cr"] for x in items)
        avg_pct = sum(x["change_pct"] for x in items) / max(len(items), 1)
        sectors.append({
            "name": name,
            "stock_count": len(items),
            "net_flow_cr": round(net_flow, 2),
            "avg_change_pct": round(avg_pct, 2),
            "direction": "INFLOW" if net_flow >= 0 else "OUTFLOW",
        })

    sectors.sort(key=lambda s: abs(s["net_flow_cr"]), reverse=True)
    stocks.sort(key=lambda s: abs(s["est_flow_cr"]), reverse=True)

    buy_pressure = sum(1 for s in stocks if s["est_flow_cr"] >= 0)
    sell_pressure = len(stocks) - buy_pressure
    net_market_flow = round(sum(s["est_flow_cr"] for s in stocks), 2)

    return {
        "market_status": market_status,
        "breadth": {
            "total": len(stocks),
            "buy_pressure": buy_pressure,
            "sell_pressure": sell_pressure,
            "net_flow_cr": net_market_flow,
        },
        "top_sectors": sectors[:6],
        "all_sectors": sectors,
        "stocks": stocks,
    }
