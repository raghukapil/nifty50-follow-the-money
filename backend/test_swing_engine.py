"""Unit tests for pure-Python Swing System engine."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List

import main
from swing_engine import CANDIDATE_EXIT, CANDIDATE_STRAT, trades_for_symbol


def _make_uptrend_candles(n: int = 340, start_price: float = 100.0) -> List[Dict[str, Any]]:
    """Build deterministic daily OHLCV bars in a steady uptrend with a tight 10-day VCP base at the end."""
    base_ts = 1700000000
    candles: List[Dict[str, Any]] = []
    for i in range(n):
        t = base_ts + i * 86400
        if i < n - 12:
            c = start_price + i * 0.45
            o = c - 0.3
            h = c + 1.2
            l = c - 1.3
            vol = 1000000
        elif i == n - 12:
            # Breakout trigger bar in history to generate at least one CLOSED/OPEN trade earlier?
            # Put a breakout earlier around bar 270, and a tight base at the tail
            c = start_price + i * 0.45
            o = c - 0.2
            h = c + 0.8
            l = c - 0.8
            vol = 1000000
        else:
            # Tight 10-day consolidation near 52-week high
            c = start_price + (n - 12) * 0.45 + 0.1 * ((i % 2) * 2 - 1)
            o = c - 0.1
            h = c + 0.35
            l = c - 0.35
            vol = 800000

        # Inject a clean VCP breakout on bar 265 so there is a completed historical trade
        if 252 <= i <= 262:
            c = start_price + 252 * 0.45
            o = c - 0.05
            h = c + 0.25
            l = c - 0.25
            vol = 700000
        elif i == 263:
            c = start_price + 252 * 0.45 + 3.0
            o = c - 2.0
            h = c + 0.5
            l = c - 2.2
            vol = 2500000

        candles.append({
            "time": t,
            "open": round(o, 2),
            "high": round(h, 2),
            "low": round(l, 2),
            "close": round(c, 2),
            "volume": vol,
        })
    return candles


def test_insufficient_history_returns_note():
    short = _make_uptrend_candles(120)
    res = trades_for_symbol("TCS", short)
    assert res["sym"] == "TCS"
    assert res["trades"] == []
    assert res["state"] is None
    assert "260+" in (res.get("note") or "")


def test_vcp_forming_setup_and_trade_simulation():
    stock = _make_uptrend_candles(340, start_price=100.0)
    nifty = _make_uptrend_candles(340, start_price=20000.0)
    res = trades_for_symbol("TCS", stock, nifty, strat=CANDIDATE_STRAT, exit_mode=CANDIDATE_EXIT)

    assert res["sym"] == "TCS"
    assert res["strat"] == "VCP tightening break"
    assert res["exit"] == "rr3_40"
    assert res["candidate"] is True
    assert res["cost_pct"] > 0.3
    assert "VCP tightening break" in res["strategies"]
    assert "rr3_40" in res["exits"]

    st = res["state"]
    assert st is not None
    assert st["trend"] is True
    assert st["near_high"] is True
    assert st["tight"] is True
    assert st["mkt_up"] is True
    assert st["state"] == "FORMING"
    assert st["trigger"] > st["stop"]
    assert st["target"] > st["trigger"]
    assert len(res["trades"]) >= 1
    assert res["summary"]["n"] >= 1


def test_swing_endpoint_contract():
    stock = _make_uptrend_candles(300, start_price=200.0)
    nifty = _make_uptrend_candles(300, start_price=22000.0)
    import time
    orig_stock = main.daily_chart_cache.get("INFY")
    orig_nifty = main.daily_chart_cache.get("^NSEI")
    main.daily_chart_cache["INFY"] = (time.monotonic(), stock)
    main.daily_chart_cache["^NSEI"] = (time.monotonic(), nifty)
    try:
        res = asyncio.run(main.get_stock_swing("INFY", strat="20-day breakout", exit="trail3"))
        assert res["sym"] == "INFY"
        assert res["strat"] == "20-day breakout"
        assert res["exit"] == "trail3"
        assert isinstance(res["trades"], list)
    finally:
        if orig_stock is None:
            main.daily_chart_cache.pop("INFY", None)
        else:
            main.daily_chart_cache["INFY"] = orig_stock
        if orig_nifty is None:
            main.daily_chart_cache.pop("^NSEI", None)
        else:
            main.daily_chart_cache["^NSEI"] = orig_nifty


if __name__ == "__main__":
    test_insufficient_history_returns_note()
    test_vcp_forming_setup_and_trade_simulation()
    test_swing_endpoint_contract()
    print("ALL SWING ENGINE TESTS PASSED")
