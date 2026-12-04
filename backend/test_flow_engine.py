"""Unit tests for Nifty 50 money-flow scoring and sector rollup."""

from flow_engine import build_flow_snapshot, compute_stock_flow


def test_compute_stock_flow_positive_and_negative():
    up = compute_stock_flow({
        "symbol": "CIPLA",
        "price": 1464.0,
        "prev_close": 1433.2,
        "day_low": 1429.5,
        "day_high": 1471.0,
        "volume": 4544629,
    })
    assert up["sector"] == "PHARMA"
    assert up["direction"] == "INFLOW"
    assert up["est_flow_cr"] > 0

    down = compute_stock_flow({
        "symbol": "RELIANCE",
        "price": 1335.7,
        "prev_close": 1349.1,
        "day_low": 1330.5,
        "day_high": 1360.4,
        "volume": 25838580,
    })
    assert down["sector"] == "ENERGY"
    assert down["direction"] == "OUTFLOW"
    assert down["est_flow_cr"] < 0


def test_build_flow_snapshot():
    snap = build_flow_snapshot([
        {"symbol": "NIFTY 50", "lastPrice": 25670},
        {"symbol": "HDFCBANK", "lastPrice": 862.0, "previousClose": 858.15, "dayLow": 855.9, "dayHigh": 871.75, "totalTradedVolume": 25079973},
        {"symbol": "RELIANCE", "lastPrice": 1335.7, "previousClose": 1349.1, "dayLow": 1330.5, "dayHigh": 1360.4, "totalTradedVolume": 25838580},
    ], market_status="LIVE")
    assert snap["breadth"]["total"] == 2
    assert len(snap["top_sectors"]) == 2
    assert snap["market_status"] == "LIVE"


if __name__ == "__main__":
    test_compute_stock_flow_positive_and_negative()
    test_build_flow_snapshot()
    print("ALL FLOW ENGINE TESTS PASSED")
