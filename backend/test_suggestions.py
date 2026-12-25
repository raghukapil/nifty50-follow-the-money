"""Unit tests for swing-suggestion helpers and the market-filter flag."""

from __future__ import annotations

from typing import Any, Dict, List

from suggestions import (
    dist_from_current,
    live_risk_reward,
    nifty_regime,
    sort_suggestions,
    suggestion_row,
)
from swing_engine import build_features


def _bars_from_closes(closes: List[float], base_ts: int = 1700000000) -> List[Dict[str, Any]]:
    bars: List[Dict[str, Any]] = []
    for i, c in enumerate(closes):
        bars.append({
            "time": base_ts + i * 86400,
            "open": round(c - 0.2, 2),
            "high": round(c + 0.5, 2),
            "low": round(c - 0.5, 2),
            "close": round(c, 2),
            "volume": 1000000,
        })
    return bars


def _uptrend_bars(n: int = 340) -> List[Dict[str, Any]]:
    closes: List[float] = []
    for i in range(n):
        if i < n - 11:
            closes.append(100.0 + i * 0.45)
        else:
            # Tight 10-day base near the highs (VCP-style tail).
            closes.append(100.0 + (n - 12) * 0.45 + 0.1 * ((i % 2) * 2 - 1))
    return _bars_from_closes(closes)


# --- live risk:reward ---


def test_live_rr_normal() -> None:
    # Target 150, current 120, stop 100 -> reward 30 / risk 20 = 1.5
    assert live_risk_reward(150.0, 120.0, 100.0) == 1.5


def test_live_rr_below_one_is_shown_not_hidden() -> None:
    # Already ran past entry: reward 10 / risk 20 = 0.5
    assert live_risk_reward(130.0, 120.0, 100.0) == 0.5


def test_live_rr_at_or_below_stop_is_none() -> None:
    assert live_risk_reward(150.0, 100.0, 100.0) is None
    assert live_risk_reward(150.0, 90.0, 100.0) is None


def test_live_rr_missing_inputs_is_none() -> None:
    assert live_risk_reward(None, 120.0, 100.0) is None
    assert live_risk_reward(150.0, None, 100.0) is None
    assert live_risk_reward(150.0, 120.0, None) is None


# --- distance from current price ---


def test_dist_from_current_price() -> None:
    assert dist_from_current(110.0, 100.0) == 10.0
    assert dist_from_current(90.0, 100.0) == -10.0
    assert dist_from_current(110.0, 0.0) is None


# --- Nifty regime ---


def test_nifty_regime_above_200dma() -> None:
    closes = [100.0] * 200 + [110.0] * 100
    reg = nifty_regime(_bars_from_closes(closes))
    assert reg["above"] is True
    assert reg["close"] == 110.0
    assert reg["dma200"] == 105.0  # last 200 closes: 100 x 100 + 100 x 110


def test_nifty_regime_below_200dma() -> None:
    closes = [100.0] * 200 + [90.0] * 100
    reg = nifty_regime(_bars_from_closes(closes))
    assert reg["above"] is False
    assert reg["close"] == 90.0


def test_nifty_regime_unknown_without_data() -> None:
    assert nifty_regime(None)["above"] is None
    assert nifty_regime([])["above"] is None
    short = nifty_regime(_bars_from_closes([100.0] * 50))
    assert short["above"] is None
    assert short["dma200"] is None


# --- market-filter known flag ---


def test_mkt_up_unknown_without_nifty_candles() -> None:
    feats = build_features(_uptrend_bars(), nifty_candles=None)
    assert feats is not None
    assert feats["mkt_known"] is False


def test_mkt_up_reflects_actual_comparison() -> None:
    below = build_features(_uptrend_bars(), nifty_candles=_bars_from_closes([100.0] * 200 + [90.0] * 100))
    assert below is not None
    assert below["mkt_known"] is True
    assert below["mkt_up"][-1] is False

    above = build_features(_uptrend_bars(), nifty_candles=_bars_from_closes([100.0] * 200 + [110.0] * 100))
    assert above is not None
    assert above["mkt_known"] is True
    assert above["mkt_up"][-1] is True


# --- suggestion rows ---


def _open_swing() -> Dict[str, Any]:
    return {
        "state": {
            "state": "OPEN",
            "p_in": 100.0,
            "stop": 90.0,
            "target": 130.0,
            "rs63": 12.5,
            "atr_pct": 2.1,
            "close": 115.0,
        },
        "summary": {"win": 60.0, "n": 10},
        "trades": [{"status": "OPEN", "t_in": 1766700000}],
    }


def _forming_swing() -> Dict[str, Any]:
    return {
        "state": {
            "state": "FORMING",
            "trigger": 120.0,
            "stop": 110.0,
            "target": 150.0,
            "rs63": -3.0,
            "atr_pct": 1.9,
            "close": 115.0,
        },
        "summary": {"win": 55.0, "n": 11},
        "trades": [],
    }


def test_row_open_uses_live_price_for_rr() -> None:
    row = suggestion_row("TEST", "Test Ltd", "IT", _open_swing(), 115.0, True)
    assert row is not None
    assert row["status"] == "OPEN"
    assert row["entry"] == 100.0
    assert row["current_price"] == 115.0
    # (130 - 115) / (115 - 90) = 0.6 — poor at the current price, shown honestly.
    assert row["live_rr"] == 0.6
    assert row["below_stop"] is False
    assert row["opened_on"] == "2025-12-26"


def test_row_forming_dist_measured_from_current_price() -> None:
    row = suggestion_row("TEST", "Test Ltd", "IT", _forming_swing(), 115.0, True)
    assert row is not None
    assert row["status"] == "SETUP READY"
    assert row["entry"] == 120.0
    assert row["trigger"] == 120.0
    # (120 / 115 - 1) * 100 = 4.35% away from the live price.
    assert row["dist_pct"] == 4.35
    # (150 - 115) / (115 - 110) = 7.0
    assert row["live_rr"] == 7.0


def test_row_forming_dist_uses_last_close_when_no_live_price() -> None:
    # No snapshot quote: dist must still be measured from the last close,
    # not left blank (regression test for the raw-argument bug).
    row = suggestion_row("TEST", "Test Ltd", "IT", _forming_swing(), None, False)
    assert row is not None
    assert row["current_price"] == 115.0
    assert row["dist_pct"] == 4.35


def test_row_below_stop_has_no_live_rr() -> None:
    row = suggestion_row("TEST", "Test Ltd", "IT", _open_swing(), 88.0, True)
    assert row is not None
    assert row["below_stop"] is True
    assert row["live_rr"] is None


def test_row_none_state_returns_none() -> None:
    assert suggestion_row("TEST", None, None, {"state": {"state": "NONE"}, "summary": {}}, 100.0, True) is None
    assert suggestion_row("TEST", None, None, {"state": None, "summary": {}}, 100.0, True) is None
    assert suggestion_row("TEST", None, None, None, 100.0, True) is None


def test_row_signal_maps_to_open() -> None:
    swing = _open_swing()
    swing["state"]["state"] = "SIGNAL"
    row = suggestion_row("TEST", "Test Ltd", "IT", swing, 115.0, True)
    assert row is not None
    assert row["status"] == "OPEN"


def test_row_falls_back_to_last_close_without_live_price() -> None:
    row = suggestion_row("TEST", "Test Ltd", "IT", _open_swing(), None, False)
    assert row is not None
    assert row["current_price"] == 115.0
    assert row["live_price"] is False


# --- sorting ---


def test_sort_ready_first_then_open_by_live_rr() -> None:
    rows = [
        {"status": "OPEN", "live_rr": 5.0, "symbol": "A"},
        {"status": "SETUP READY", "live_rr": 1.0, "symbol": "B"},
        {"status": "OPEN", "live_rr": 2.0, "symbol": "C"},
        {"status": "SETUP READY", "live_rr": 3.0, "symbol": "D"},
        {"status": "OPEN", "live_rr": None, "symbol": "E"},
    ]
    ordered = [r["symbol"] for r in sort_suggestions(rows)]
    assert ordered == ["D", "B", "A", "C", "E"]
