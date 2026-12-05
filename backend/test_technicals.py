"""Unit tests for moving averages, S/R zones, and technical summary metrics."""

import asyncio
from datetime import datetime, timedelta, timezone

import main
from technicals import (
    compute_moving_averages,
    compute_resistance_zones,
    compute_support_zones,
    compute_technical_summary,
)

IST = timezone(timedelta(hours=5, minutes=30))


def _make_daily_candles(closes, lows=None, highs=None, opens=None, volumes=None):
    base = datetime(2025, 1, 1, 9, 15, tzinfo=IST)
    candles = []
    for idx, close in enumerate(closes):
        ts = int((base + timedelta(days=idx)).timestamp())
        c = float(close)
        o = float(opens[idx]) if opens is not None else c
        l = float(lows[idx]) if lows is not None else c - 5.0
        h = float(highs[idx]) if highs is not None else c + 5.0
        v = int(volumes[idx]) if volumes is not None else 100000
        candles.append({
            "time": ts,
            "open": o,
            "high": h,
            "low": l,
            "close": c,
            "volume": v,
        })
    return candles


def test_moving_averages_20_50_200():
    # 250 ascending daily closes: 101 .. 350
    closes = [100.0 + i for i in range(1, 251)]
    candles = _make_daily_candles(closes)
    result = compute_moving_averages(candles, display_count=250)

    # Latest close = 350
    # 20 SMA of 331..350 = 340.5
    # 50 SMA of 301..350 = 325.5
    # 200 SMA of 151..350 = 250.5
    assert result["latest"]["ma20"] == 340.5
    assert result["latest"]["ma50"] == 325.5
    assert result["latest"]["ma200"] == 250.5
    assert len(result["ma20"]) == 250 - 19
    assert len(result["ma50"]) == 250 - 49
    assert len(result["ma200"]) == 250 - 199


def test_moving_averages_with_2y_warmup_covers_display_window():
    # 452 bars total, display_count=252 -> 200 SMA should cover all 252 displayed days
    closes = [500.0 + i * 0.5 for i in range(452)]
    candles = _make_daily_candles(closes)
    result = compute_moving_averages(candles, display_count=252)

    assert len(result["ma20"]) == 252
    assert len(result["ma50"]) == 252
    assert len(result["ma200"]) == 252


def test_support_zones_cluster_repeated_bounces():
    # Build 120 daily bars with two clear support shelves around ~1000 and ~1080,
    # ending at 1140 above both support zones.
    closes = []
    lows = []
    highs = []
    for i in range(120):
        if i in (15, 45):
            # Deep bounce around 1000
            closes.append(1012.0)
            lows.append(998.0 + (i % 2) * 3.0)
            highs.append(1025.0)
        elif i in (75, 100):
            # Higher support shelf around 1080
            closes.append(1090.0)
            lows.append(1078.0 + (i % 2) * 3.0)
            highs.append(1105.0)
        elif i < 60:
            closes.append(1045.0 + (i % 7) * 4.0)
            lows.append(1035.0)
            highs.append(1065.0)
        else:
            closes.append(1125.0 + (i % 6) * 3.0)
            lows.append(1118.0)
            highs.append(1145.0)
    closes[-1] = 1140.0
    lows[-1] = 1132.0
    highs[-1] = 1148.0

    candles = _make_daily_candles(closes, lows=lows, highs=highs)
    zones = compute_support_zones(candles)

    assert len(zones) >= 2
    assert zones[0]["label"] == "S1"
    assert zones[0]["low"] > zones[1]["low"]
    # Nearest support should capture ~1078-1090 zone, deeper support ~998-1012
    assert any(990.0 <= z["low"] <= 1010.0 and z["strength"] >= 2 for z in zones)
    assert any(1070.0 <= z["low"] <= 1090.0 and z["strength"] >= 2 for z in zones)


def test_get_stock_chart_returns_ma_and_support_zones():
    bars = _make_daily_candles([100.0 + i for i in range(260)])
    orig_daily = main.yahoo.fetch_daily_chart
    orig_index = main.yahoo.fetch_index_daily_chart
    orig_series = main.yahoo.fetch_chart_series
    main.daily_chart_cache.clear()
    main.intraday_chart_cache.clear()

    async def fake_daily(_symbol: str, yahoo_range: str = "2y"):
        return bars

    async def fake_index(_index_ticker: str = "^NSEI", yahoo_range: str = "2y"):
        return bars

    series_calls = []

    async def fake_series(symbol: str, interval: str = "1d", yahoo_range: str = "6mo"):
        series_calls.append((symbol, interval, yahoo_range))
        return bars[-10:]

    main.yahoo.fetch_daily_chart = fake_daily
    main.yahoo.fetch_index_daily_chart = fake_index
    main.yahoo.fetch_chart_series = fake_series

    async def _run_cases():
        # Default: 6m + 1d -> slices 126 daily bars without hitting fetch_chart_series
        res = await main.get_stock_chart("RELIANCE")
        assert res["symbol"] == "RELIANCE"
        assert res["interval"] == "1d"
        assert res["chart_range"] == "6m"
        assert res["effective_range"] == "6m"
        assert len(res["candles"]) == 126
        assert len(res["daily_candles"]) == 252
        assert res["moving_averages"]["latest"]["ma20"] is not None
        assert res["moving_averages"]["latest"]["ma50"] is not None
        assert res["moving_averages"]["latest"]["ma200"] is not None
        assert isinstance(res["support_zones"], list)
        assert isinstance(res["resistance_zones"], list)
        assert "atr14" in res["technical_summary"]
        assert series_calls == []

        # 3m + 1d -> last 63 daily bars
        res_3m = await main.get_stock_chart("RELIANCE", range="3m", interval="1d")
        assert res_3m["interval"] == "1d"
        assert res_3m["chart_range"] == "3m"
        assert res_3m["effective_range"] == "3m"
        assert len(res_3m["candles"]) == 63

        # 1y + 1d -> last 252 daily bars
        res_1y = await main.get_stock_chart("RELIANCE", range="1y", interval="1d")
        assert res_1y["interval"] == "1d"
        assert res_1y["chart_range"] == "1y"
        assert res_1y["effective_range"] == "1y"
        assert len(res_1y["candles"]) == 252

        # 1w + 1d -> last 7 daily bars
        res_1w = await main.get_stock_chart("RELIANCE", range="1w", interval="1d")
        assert res_1w["effective_range"] == "1w"
        assert len(res_1w["candles"]) == 7

        # 1w + 1m -> calls fetch_chart_series("RELIANCE", "1m", "7d")
        res_1m = await main.get_stock_chart("RELIANCE", range="1w", interval="1m")
        assert res_1m["interval"] == "1m"
        assert res_1m["chart_range"] == "1w"
        assert res_1m["effective_range"] == "1w"
        assert len(res_1m["candles"]) == 10
        assert series_calls[-1] == ("RELIANCE", "1m", "7d")

        # 6m + 1h -> calls fetch_chart_series("RELIANCE", "1h", "6mo")
        res_1h = await main.get_stock_chart("RELIANCE", range="6m", interval="1h")
        assert res_1h["interval"] == "1h"
        assert res_1h["chart_range"] == "6m"
        assert res_1h["effective_range"] == "6m"
        assert series_calls[-1] == ("RELIANCE", "1h", "6mo")

        # 6m + 5m -> safely clamped to yahoo_range="1mo", effective_range="1m"
        res_5m_clamped = await main.get_stock_chart("RELIANCE", range="6m", interval="5m")
        assert res_5m_clamped["interval"] == "5m"
        assert res_5m_clamped["chart_range"] == "6m"
        assert res_5m_clamped["effective_range"] == "1m"
        assert series_calls[-1] == ("RELIANCE", "5m", "1mo")

        # Invalid range / interval -> 422
        from fastapi import HTTPException
        for bad_kwargs in ({"range": "2y", "interval": "1d"}, {"range": "6m", "interval": "2h"}):
            raised = False
            try:
                await main.get_stock_chart("RELIANCE", **bad_kwargs)
            except HTTPException as exc:
                raised = exc.status_code == 422
            assert raised

    try:
        asyncio.run(_run_cases())
    finally:
        main.yahoo.fetch_daily_chart = orig_daily
        main.yahoo.fetch_index_daily_chart = orig_index
        main.yahoo.fetch_chart_series = orig_series
        main.daily_chart_cache.clear()
        main.intraday_chart_cache.clear()


def test_resistance_zones_cluster_repeated_peaks_closest_first():
    # Build 120 daily bars with two resistance ceilings near ~1220 (R1) and ~1300 (R2),
    # ending at 1140 below both zones.
    closes = []
    lows = []
    highs = []
    for i in range(120):
        if i in (15, 45):
            # Higher resistance peak around 1300
            closes.append(1286.0)
            lows.append(1272.0)
            highs.append(1302.0 - (i % 2) * 3.0)
        elif i in (75, 100):
            # Lower resistance peak around 1220
            closes.append(1208.0)
            lows.append(1196.0)
            highs.append(1222.0 - (i % 2) * 3.0)
        elif i < 60:
            closes.append(1245.0 - (i % 7) * 4.0)
            lows.append(1230.0)
            highs.append(1260.0)
        else:
            closes.append(1165.0 - (i % 6) * 3.0)
            lows.append(1152.0)
            highs.append(1182.0)
    closes[-1] = 1140.0
    lows[-1] = 1132.0
    highs[-1] = 1148.0

    candles = _make_daily_candles(closes, lows=lows, highs=highs)
    zones = compute_resistance_zones(candles)

    assert len(zones) == 2
    assert zones[0]["label"] == "R1"
    assert zones[1]["label"] == "R2"
    assert zones[0]["low"] < zones[1]["low"]
    assert any(1200.0 <= z["high"] <= 1230.0 and z["strength"] >= 2 for z in zones)
    assert any(1280.0 <= z["high"] <= 1310.0 and z["strength"] >= 2 for z in zones)


def test_resistance_zones_empty_at_fresh_highs():
    closes = [100.0 + i for i in range(60)]
    highs = [c + 2.0 for c in closes]
    lows = [c - 2.0 for c in closes]
    # Push final close far above all prior highs
    closes[-1] = 200.0
    highs[-1] = 205.0
    lows[-1] = 195.0
    candles = _make_daily_candles(closes, lows=lows, highs=highs)
    assert compute_resistance_zones(candles) == []


def test_technical_summary_bullish_golden_cross_rvol_cmf_rs():
    # 220 bars declining then 100 bars strongly rallying -> Golden Cross occurs inside window
    closes = [500.0 - i * 0.4 for i in range(200)] + [420.0 + i * 2.2 for i in range(1, 101)]
    opens = [c - 2.0 for c in closes]
    lows = [c - 4.0 for c in closes]
    highs = [c + 4.0 for c in closes]
    for idx in range(len(closes) - 20, len(closes)):
        lows[idx] = closes[idx] - 6.0
        highs[idx] = closes[idx] + 1.0
    volumes = [100000] * len(closes)
    # Surge volume 3x on final bullish bar closing near high
    volumes[-1] = 300000
    opens[-1] = closes[-1] - 6.0
    lows[-1] = closes[-1] - 7.0
    highs[-1] = closes[-1] + 0.5

    candles = _make_daily_candles(closes, lows=lows, highs=highs, opens=opens, volumes=volumes)
    nifty_closes = [20000.0 + i * 10.0 for i in range(len(closes))]
    nifty_candles = _make_daily_candles(nifty_closes)

    summary = compute_technical_summary(candles, nifty_daily_candles=nifty_candles)
    expected_keys = {
        "atr14", "atr_pct", "rsi14", "rsi_divergence", "rvol", "avg_vol_20",
        "up_down_vol_20", "cmf20", "ma20", "ma50", "ma200", "ma_alignment",
        "slope_200_pct", "ma_spread_pct", "cross_state", "sessions_since_cross",
        "dist_200_pct", "rs_60d", "rs_20d", "drawdown_52w_pct", "range_pos_52w_pct",
        "risk_reward",
    }
    assert set(summary.keys()) == expected_keys
    assert summary["ma_alignment"] == "BULLISH_STACK"
    assert summary["cross_state"] == "GOLDEN_CROSS"
    assert summary["sessions_since_cross"] is not None and summary["sessions_since_cross"] >= 0
    assert summary["ma_spread_pct"] > 0
    assert summary["dist_200_pct"] > 0
    assert summary["slope_200_pct"] > 0
    assert summary["avg_vol_20"] == 100000
    assert summary["rvol"] == 3.0
    assert summary["up_down_vol_20"] == 10.0
    assert summary["cmf20"] is not None and summary["cmf20"] > 0.3
    assert summary["rsi14"] is not None and summary["rsi14"] > 70.0
    assert summary["atr14"] is not None and summary["atr_pct"] is not None
    assert summary["rs_60d"] is not None and summary["rs_60d"] > 0
    assert summary["rs_20d"] is not None and summary["rs_20d"] > 0
    assert -1.0 < summary["drawdown_52w_pct"] <= 0.0
    assert summary["range_pos_52w_pct"] > 99.0
    assert summary["risk_reward"] is not None and summary["risk_reward"] > 0


def test_technical_summary_bearish_death_cross_and_pullback():
    # 200 bars rising then 100 bars falling -> Death Cross + Bearish Stack
    bear_closes = [200.0 + i * 0.4 for i in range(200)] + [280.0 - i * 1.8 for i in range(1, 101)]
    bear_opens = [c + 2.0 for c in bear_closes]
    bear_lows = [c - 3.0 for c in bear_closes]
    bear_highs = [c + 3.0 for c in bear_closes]
    bear_candles = _make_daily_candles(bear_closes, lows=bear_lows, highs=bear_highs, opens=bear_opens)

    bear_summary = compute_technical_summary(bear_candles)
    assert bear_summary["cross_state"] == "DEATH_CROSS"
    assert bear_summary["ma_alignment"] == "BEARISH_STACK"
    assert bear_summary["ma_spread_pct"] < 0
    assert bear_summary["dist_200_pct"] < 0
    assert bear_summary["drawdown_52w_pct"] < -25.0

    # Pullback in uptrend: MA50 > MA200, price pulls back below MA20 while holding above MA200
    pb_closes = [100.0 + i * 0.5 for i in range(250)] + [225.0 - i * 1.2 for i in range(1, 18)]
    pb_candles = _make_daily_candles(pb_closes)
    pb_summary = compute_technical_summary(pb_candles)
    assert pb_summary["cross_state"] == "GOLDEN_CROSS"
    assert pb_summary["ma_alignment"] == "PULLBACK_UPTREND"


def test_technical_summary_rsi_divergence_and_empty_handling():
    empty_summary = compute_technical_summary([])
    assert empty_summary["atr14"] is None
    assert empty_summary["rsi_divergence"] == "NONE"
    assert empty_summary["ma_alignment"] == "MIXED"

    # Construct a bullish RSI divergence: sharp drop to 100 at bar -22, bounce to 118,
    # then milder lower low to 97 at bar -6 so RSI makes a higher low.
    closes = [140.0 - i * 0.2 for i in range(40)]
    closes += [132.0, 124.0, 115.0, 106.0, 100.0, 106.0, 112.0, 118.0, 115.0, 111.0,
               108.0, 105.0, 103.0, 101.0, 99.0, 98.0, 101.0, 104.0, 107.0, 109.0]
    lows = [c - 2.0 for c in closes]
    lows[-16] = 99.0   # First pivot low
    lows[-5] = 96.0    # Lower price pivot low (recent)
    highs = [c + 2.0 for c in closes]
    candles = _make_daily_candles(closes, lows=lows, highs=highs)
    summary = compute_technical_summary(candles)
    assert summary["rsi_divergence"] == "BULLISH"
    assert summary["rs_60d"] is None
    assert summary["rs_20d"] is None


if __name__ == "__main__":
    test_moving_averages_20_50_200()
    test_moving_averages_with_2y_warmup_covers_display_window()
    test_support_zones_cluster_repeated_bounces()
    test_resistance_zones_cluster_repeated_peaks_closest_first()
    test_resistance_zones_empty_at_fresh_highs()
    test_technical_summary_bullish_golden_cross_rvol_cmf_rs()
    test_technical_summary_bearish_death_cross_and_pullback()
    test_technical_summary_rsi_divergence_and_empty_handling()
    test_get_stock_chart_returns_ma_and_support_zones()
    print("ALL TECHNICAL TESTS PASSED")
