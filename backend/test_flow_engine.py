"""Unit tests for Nifty 50 money-flow scoring and sector rollup."""

from flow_engine import INDICES_CONFIG, build_flow_snapshot, compute_stock_flow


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


def test_nifty500_config_loaded():
    nifty500 = next((c for c in INDICES_CONFIG if c.get("key") == "NIFTY 500"), None)
    assert nifty500 is not None
    assert nifty500["yahoo_ticker"] == "^CRSLDX"
    assert nifty500["nse_name"] == "NIFTY 500"
    assert nifty500.get("broad") is True
    assert len(nifty500["sectors"]) >= 150
    banknifty_idx = next(i for i, c in enumerate(INDICES_CONFIG) if c.get("key") == "BANK NIFTY")
    nifty500_idx = next(i for i, c in enumerate(INDICES_CONFIG) if c.get("key") == "NIFTY 500")
    assert nifty500_idx == banknifty_idx + 1


def test_compute_stock_flow_uses_meta_industry_fallback():
    base = {
        "price": 500.0,
        "prev_close": 490.0,
        "day_low": 488.0,
        "day_high": 505.0,
        "volume": 100000,
    }
    chem = compute_stock_flow({
        **base,
        "symbol": "UNMAPPEDCHEM",
        "meta": {"companyName": "Unmapped Chem Ltd", "industry": "Specialty Chemicals"},
    }, sector_map={})
    assert chem["sector"] == "CHEMICALS"
    assert chem["name"] == "Unmapped Chem Ltd"

    fin = compute_stock_flow({
        **base,
        "symbol": "UNMAPPEDFIN",
        "meta": {"industry": "Financial Services"},
    }, sector_map={})
    assert fin["sector"] == "FINANCIALS"

    pharma = compute_stock_flow({
        **base,
        "symbol": "UNMAPPEDBIO",
        "meta": {"industry": "Pharmaceuticals & Biotechnology"},
    }, sector_map={})
    assert pharma["sector"] == "PHARMA"

    explicit = compute_stock_flow({
        **base,
        "symbol": "UNMAPPEDCHEM",
        "sector": "CUSTOM",
        "meta": {"industry": "Specialty Chemicals"},
    }, sector_map={})
    assert explicit["sector"] == "CUSTOM"

    other = compute_stock_flow({
        **base,
        "symbol": "UNMAPPEDNONE",
        "meta": None,
    }, sector_map={})
    assert other["sector"] == "OTHER"


def test_duplicate_symbol_deduped_last_row_wins():
    """Regression: ETERNAL appeared twice in the ranking with different
    flows. One symbol => one row; the last (freshest) quote wins."""
    snap = build_flow_snapshot([
        {"symbol": "NIFTY 50", "lastPrice": 25280},
        {"symbol": "ETERNAL", "price": 324.70, "prev_close": 324.60,
         "day_low": 320.0, "day_high": 330.0, "volume": 5_000_000},
        {"symbol": "ETERNAL", "price": 324.70, "prev_close": 325.50,
         "day_low": 318.0, "day_high": 326.0, "volume": 9_000_000},
    ], market_status="CLOSED")
    assert [s["symbol"] for s in snap["stocks"]] == ["ETERNAL"]
    assert snap["breadth"]["total"] == 1
    assert snap["breadth"]["buy_pressure"] + snap["breadth"]["sell_pressure"] == 1
    # Last row wins: prev_close 325.50 => negative day change. (The flow
    # itself stays positive here because the close sits near the day high
    # — MFM is about position in the range, not the day change.)
    assert snap["stocks"][0]["change_pct"] < 0
    assert snap["stocks"][0]["prev_close"] == 325.50


def test_totals_reconcile_from_one_source():
    """Header total, sector totals and stock list must all add up."""
    rows = [{"symbol": "NIFTY 50", "lastPrice": 25280}]
    for i in range(52):
        rows.append({
            "symbol": f"STK{i:02d}", "price": 100.0 + i, "prev_close": 100.0,
            "day_low": 99.0, "day_high": 101.0 + i, "volume": 1_000_000,
        })
    snap = build_flow_snapshot(rows, market_status="CLOSED")
    header = snap["breadth"]["net_flow_cr"]
    assert header == round(sum(s["net_flow_cr"] for s in snap["all_sectors"]), 2)
    assert header == round(sum(s["est_flow_cr"] for s in snap["stocks"]), 2)
    assert snap["breadth"]["total"] == 52


def test_change_pct_derived_from_price_and_prev_close():
    """Regression: list showed +0.19% while the drawer showed -0.21% for
    the same stock, because change_pct preferred the provider's pChange
    while the rupee change came from price - prev_close. The % is now
    derived from the displayed price / prev_close pair."""
    row = compute_stock_flow({
        "symbol": "DIVISLAB", "price": 12905.0, "prev_close": 12932.2,
        "day_low": 12800.0, "day_high": 13060.0, "volume": 180000,
        "pChange": 0.19,
    })
    assert row["change_pct"] == -0.21
    assert (row["price"] - row["prev_close"] < 0) == (row["change_pct"] < 0)


def test_change_pct_falls_back_to_provider_without_prev_close():
    row = compute_stock_flow({
        "symbol": "DIVISLAB", "price": 12905.0,
        "day_low": 12800.0, "day_high": 13060.0, "volume": 180000,
        "pChange": 0.19,
    })
    assert row["change_pct"] == 0.19


if __name__ == "__main__":
    test_compute_stock_flow_positive_and_negative()
    test_build_flow_snapshot()
    test_nifty500_config_loaded()
    test_compute_stock_flow_uses_meta_industry_fallback()
    test_duplicate_symbol_deduped_last_row_wins()
    test_totals_reconcile_from_one_source()
    test_change_pct_derived_from_price_and_prev_close()
    test_change_pct_falls_back_to_provider_without_prev_close()
    print("ALL FLOW ENGINE TESTS PASSED")
