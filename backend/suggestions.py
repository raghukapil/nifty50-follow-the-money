"""Swing-suggestion aggregation for the home page.

Pure helpers (no network, no app state) that turn one stock's
``trades_for_symbol`` result plus its current price into a single
suggestion row. Kept separate from ``main.py`` so the maths is unit
testable without Yahoo/NSE access.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from technicals import normalize_daily_candles

IST = timezone(timedelta(hours=5, minutes=30))


def live_risk_reward(
    target: Optional[float], current: Optional[float], stop: Optional[float]
) -> Optional[float]:
    """Live risk:reward for a long held at ``current``.

    ``(target - current) / (current - stop)``. Returns ``None`` when the
    ratio is meaningless: no target, no current price, or the current
    price is at/below the stop (the trade's risk leg is already gone).
    A value below 1.0 means less than 1 unit of reward is left per unit
    of risk at the current price — the honest signal, not the 1:3 the
    setup promised at its original entry.
    """
    if target is None or current is None or stop is None:
        return None
    if current <= 0 or stop <= 0 or target <= 0:
        return None
    risk = current - stop
    if risk <= 0:
        return None
    return round((target - current) / risk, 2)


def dist_from_current(
    trigger: Optional[float], current: Optional[float]
) -> Optional[float]:
    """How far (%) the trigger sits from the *current* price.

    Positive means the trigger is above the current price. Measured
    from the live price, not the previous close — the old ``dist_pct``
    in the swing state is measured from the last daily close, which
    understates the distance once the market is moving.
    """
    if trigger is None or current is None or current <= 0:
        return None
    return round(((trigger / current) - 1.0) * 100.0, 2)


def nifty_regime(nifty_candles: Optional[List[Dict[str, Any]]]) -> Dict[str, Any]:
    """Nifty close vs its 200-day SMA, from real candles.

    Returns ``above`` as True/False, or None when there are not enough
    candles (fewer than 200) or no candles at all — the caller must
    display "unknown" in that case, never default to above.
    """
    if not nifty_candles:
        return {"close": None, "dma200": None, "above": None, "as_of": None}
    ordered = normalize_daily_candles(nifty_candles)
    if len(ordered) < 200:
        last = ordered[-1] if ordered else None
        return {
            "close": round(float(last["close"]), 2) if last else None,
            "dma200": None,
            "above": None,
            "as_of": (
                datetime.fromtimestamp(int(last["time"]), tz=IST).strftime("%Y-%m-%d")
                if last
                else None
            ),
        }
    closes = [float(b["close"]) for b in ordered]
    dma200 = sum(closes[-200:]) / 200.0
    last = ordered[-1]
    close = float(last["close"])
    return {
        "close": round(close, 2),
        "dma200": round(dma200, 2),
        "above": bool(close > dma200),
        "as_of": datetime.fromtimestamp(int(last["time"]), tz=IST).strftime("%Y-%m-%d"),
    }


def _opened_on(trades: List[Dict[str, Any]]) -> Optional[str]:
    """IST date the currently open/signal trade was entered, if any."""
    for trade in reversed(trades or []):
        if trade.get("status") in ("OPEN", "SIGNAL") and trade.get("t_in"):
            return datetime.fromtimestamp(int(trade["t_in"]), tz=IST).strftime("%Y-%m-%d")
    return None


def suggestion_row(
    symbol: str,
    name: Optional[str],
    sector: Optional[str],
    swing: Optional[Dict[str, Any]],
    current_price: Optional[float],
    live_price: bool,
) -> Optional[Dict[str, Any]]:
    """Map one stock's swing result to a home-page suggestion row.

    Returns None when the stock has no actionable suggestion (no state,
    or state NONE). OPEN and SIGNAL both map to status "OPEN"
    (a SIGNAL fired at the last close and opens next session);
    FORMING maps to "SETUP READY".
    """
    if not swing:
        return None
    state = swing.get("state") or {}
    status = state.get("state")
    summary = swing.get("summary") or {}
    if status in ("OPEN", "SIGNAL"):
        entry = state.get("p_in")
        stop = state.get("stop")
        target = state.get("target")
        row_status = "OPEN"
        trigger = None
        dist_pct = None
    elif status == "FORMING":
        entry = state.get("trigger")
        stop = state.get("stop")
        target = state.get("target")
        row_status = "SETUP READY"
        trigger = state.get("trigger")
        dist_pct = None  # filled in below from the resolved current price
    else:
        return None
    if entry is None or stop is None or target is None:
        return None
    current = current_price if current_price is not None else state.get("close")
    below_stop = bool(current is not None and current <= stop)
    if row_status == "SETUP READY":
        # Distance from the *resolved* current price (live quote when
        # available, else last close) — not from the raw argument, which
        # may be None when the snapshot has no quote for the symbol.
        dist_pct = dist_from_current(trigger, current)
    return {
        "symbol": symbol,
        "name": name or symbol,
        "sector": sector,
        "status": row_status,
        "entry": round(float(entry), 2),
        "stop": round(float(stop), 2),
        "target": round(float(target), 2),
        "trigger": round(float(trigger), 2) if trigger is not None else None,
        "current_price": round(float(current), 2) if current is not None else None,
        "live_price": bool(live_price),
        "dist_pct": dist_pct,
        "live_rr": live_risk_reward(target, current, stop),
        "below_stop": below_stop,
        "rs63": state.get("rs63"),
        "atr_pct": state.get("atr_pct"),
        "win_rate": summary.get("win"),
        "trades": summary.get("n", 0),
        "opened_on": _opened_on(swing.get("trades") or []) if row_status == "OPEN" else None,
    }


def sort_suggestions(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """SETUP READY first, then OPEN; each group by live R:R descending.

    Rows with no computable live R:R (e.g. price at/below the stop)
    sort last inside their group.
    """
    def key(row: Dict[str, Any]) -> Any:
        group = 0 if row.get("status") == "SETUP READY" else 1
        rr = row.get("live_rr")
        return (group, 0 if rr is not None else 1, -(rr if rr is not None else 0.0))

    return sorted(rows, key=key)
