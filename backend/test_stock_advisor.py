"""Unit tests for institutional stock advisor, parsers, and API contracts."""

from nse_client import NSEClient
from stock_advisor import build_stock_analysis, detect_sector_mode
from yahoo_client import YahooFinanceClient


def _base_stock(symbol: str = "TCS", sector: str = "IT", price: float = 4000.0, mfm: float = 0.45):
    return {
        "symbol": symbol,
        "name": symbol,
        "sector": sector,
        "price": price,
        "prev_close": price * 0.99,
        "day_low": price * 0.985,
        "day_high": price * 1.01,
        "w52_low": price * 0.78,
        "w52_high": price * 1.08,
        "change_pct": 1.0,
        "volume": 2500000,
        "traded_value_cr": 1000.0,
        "mfm": mfm,
        "est_flow_cr": round(1000.0 * mfm, 2),
        "pressure_pct": 45,
        "direction": "INFLOW" if mfm >= 0 else "OUTFLOW",
    }


def _base_tech(
    ma_alignment: str = "BULLISH_STACK",
    cross_state: str = "GOLDEN_CROSS",
    dist_200: float = 5.0,
    slope_200: float = 0.4,
    rsi14: float = 58.0,
    rvol: float = 1.4,
    cmf20: float = 0.12,
    rr: float = 2.4,
    dd_52w: float = -7.0,
    rs_60d: float = 4.2,
):
    return {
        "atr14": 60.0,
        "atr_pct": 1.5,
        "rsi14": rsi14,
        "rsi_divergence": "NONE",
        "rvol": rvol,
        "avg_vol_20": 1800000,
        "up_down_vol_20": 1.45,
        "cmf20": cmf20,
        "ma20": 3950.0,
        "ma50": 3880.0,
        "ma200": 3800.0,
        "ma_alignment": ma_alignment,
        "slope_200_pct": slope_200,
        "ma_spread_pct": 2.1,
        "cross_state": cross_state,
        "sessions_since_cross": 18,
        "dist_200_pct": dist_200,
        "rs_60d": rs_60d,
        "rs_20d": 1.8,
        "drawdown_52w_pct": dd_52w,
        "range_pos_52w_pct": 72.0,
        "risk_reward": rr,
    }


def _strong_fundamentals(price: float = 4000.0):
    return {
        "trailing_pe": 22.0,
        "forward_pe": 19.5,
        "peg_ratio": 1.05,
        "price_to_book": 6.2,
        "ev_to_ebitda": 10.2,
        "fcf_yield_pct": 4.2,
        "dividend_yield_pct": 1.8,
        "payout_ratio_pct": 55.0,
        "beta": 0.85,
        "target_mean_price": round(price * 1.22, 2),
        "target_low_price": round(price * 1.05, 2),
        "target_high_price": round(price * 1.35, 2),
        "roe_pct": 32.0,
        "roa_pct": 20.0,
        "roce_pct": 28.0,
        "opm_pct": 24.5,
        "opm_delta_bps": 40.0,
        "cfo_to_pat": 1.05,
        "cfo_to_pat_3y": 1.02,
        "rev_growth_pct": 12.5,
        "rev_cagr_3y_pct": 11.2,
        "fwd_eps_growth_pct": 16.5,
        "eps_cagr_3y_pct": 15.0,
        "eps_revision_90d_pct": 3.2,
        "latest_eps_surprise_pct": 4.1,
        "net_debt_to_ebitda": -0.6,
        "icr": 25.0,
        "share_count_cagr_pct": -0.5,
        "institution_pct": 26.0,
        "next_earnings_date": "2027-01-14",
        "days_to_earnings": 40,
    }


def _moderate_fundamentals(price: float = 1500.0):
    return {
        "trailing_pe": 27.0,
        "forward_pe": 25.5,
        "peg_ratio": 1.45,
        "price_to_book": 4.2,
        "ev_to_ebitda": 13.0,
        "fcf_yield_pct": 2.4,
        "dividend_yield_pct": 1.2,
        "payout_ratio_pct": 15.0,
        "beta": 1.0,
        "target_mean_price": round(price * 1.08, 2),
        "target_low_price": round(price * 0.92, 2),
        "target_high_price": round(price * 1.22, 2),
        "roe_pct": 16.0,
        "roa_pct": 11.0,
        "roce_pct": 15.5,
        "opm_pct": 18.0,
        "opm_delta_bps": -80.0,
        "cfo_to_pat": 0.78,
        "cfo_to_pat_3y": 0.80,
        "rev_growth_pct": 8.0,
        "rev_cagr_3y_pct": 9.0,
        "fwd_eps_growth_pct": 11.0,
        "eps_cagr_3y_pct": 10.5,
        "eps_revision_90d_pct": 0.5,
        "latest_eps_surprise_pct": 1.0,
        "net_debt_to_ebitda": 1.8,
        "icr": 3.5,
        "share_count_cagr_pct": 0.0,
        "institution_pct": 22.0,
    }


def test_invest_verdict():
    res = build_stock_analysis(
        symbol="TCS",
        stock_snapshot=_base_stock("TCS", "IT", 4000.0, mfm=0.5),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 3880.0, "high": 3940.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 4180.0, "high": 4240.0, "strength": 2}],
        fundamentals=_strong_fundamentals(4000.0),
        nse_info={"delivery_pct": 58.0, "pledge_pct": 0.0, "governance_alerts": []},
        sector_snapshot={"name": "IT", "net_flow_cr": 450.0, "direction": "INFLOW"},
        participant_oi_summary={"fii_fut_long_pct": 52.0},
    )
    assert res["verdict"] == "INVEST"
    assert res["sector_mode"] == "NON_FINANCIAL"
    assert res["scores"]["fundamental"] >= 70
    assert res["scores"]["technical"] >= 68
    assert res["valuation_summary"]["upside_pct"] >= 15.0
    assert res["override_alert"] is None
    assert isinstance(res["playbook"]["target_r1"], float)
    assert isinstance(res["playbook"]["target_fair_value"], float)
    assert isinstance(res["playbook"]["risk_reward"], float)
    assert set(res["tabs"].keys()) == {
        "valuation",
        "growth_quality",
        "balance_sheet",
        "flow_technicals",
        "red_flags_catalysts",
    }


def test_hold_and_average_verdict():
    # Moderate fundamentals + dip to S1 -> 4/4 gates pass -> HOLD & AVERAGE
    res = build_stock_analysis(
        symbol="INFY",
        stock_snapshot=_base_stock("INFY", "IT", 1500.0, mfm=0.12),
        technical_summary=_base_tech(
            ma_alignment="PULLBACK_UPTREND",
            dist_200=1.2,
            rsi14=38.0,
            rvol=0.95,
            cmf20=0.01,
            rr=1.9,
            rs_60d=-1.0,
        ),
        support_zones=[
            {"label": "S1", "low": 1480.0, "high": 1515.0, "strength": 3},
            {"label": "S2", "low": 1410.0, "high": 1440.0, "strength": 2},
        ],
        resistance_zones=[{"label": "R1", "low": 1610.0, "high": 1640.0, "strength": 2}],
        fundamentals=_moderate_fundamentals(1500.0),
        nse_info={"delivery_pct": 44.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    assert res["verdict"] == "HOLD & AVERAGE", f"Got {res['verdict']} ({res['scores']})"
    assert res["playbook"]["averaging"]["eligible"] is True
    assert res["playbook"]["averaging"]["passed_count"] == 4


def test_dip_below_200dma_is_accumulate_not_sell():
    # Quality 3-5Y compounder down -10% below 200-DMA with Death Cross & atr_pct 3.8% -> NOT SELL, NOT HIGH risk
    tech = _base_tech(
        ma_alignment="BEARISH_STACK",
        cross_state="DEATH_CROSS",
        dist_200=-10.0,
        slope_200=-0.1,
        rsi14=36.0,
        rvol=1.1,
        cmf20=-0.04,
        rr=2.2,
        dd_52w=-16.0,
        rs_60d=-4.0,
    )
    tech["atr_pct"] = 3.8
    res = build_stock_analysis(
        symbol="ASIANPAINT",
        stock_snapshot=_base_stock("ASIANPAINT", "CONSUMER", 2500.0, mfm=0.1),
        technical_summary=tech,
        support_zones=[{"label": "S1", "low": 2460.0, "high": 2520.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 2780.0, "high": 2840.0, "strength": 2}],
        fundamentals=_moderate_fundamentals(2500.0),
        nse_info={"delivery_pct": 55.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    assert res["verdict"] in ("HOLD & AVERAGE", "INVEST"), f"Got {res['verdict']}"
    assert res["valuation_summary"]["risk_rating"] != "HIGH"
    assert res["override_alert"] is None


def test_hold_wait_for_s1_verdict():
    # Fundamentals intact & no falling knife, but extended above S1 / 200D
    res = build_stock_analysis(
        symbol="WIPRO",
        stock_snapshot=_base_stock("WIPRO", "IT", 600.0, mfm=0.05),
        technical_summary=_base_tech(
            ma_alignment="MIXED",
            dist_200=8.0,
            rsi14=52.0,
            rvol=0.9,
            cmf20=0.02,
            rr=1.4,
            dd_52w=-3.0,
            rs_60d=-0.5,
        ),
        support_zones=[{"label": "S1", "low": 540.0, "high": 555.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 635.0, "high": 650.0, "strength": 2}],
        fundamentals=_moderate_fundamentals(600.0),
        nse_info={"delivery_pct": 42.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    assert res["verdict"] == "HOLD — WAIT FOR S1", f"Got {res['verdict']} ({res['scores']})"
    assert res["playbook"]["averaging"]["eligible"] is False


def test_missing_fundamentals_and_hold_do_not_add():
    # Missing external fundamentals must NOT default to SELL; yields 50-70 baseline and provisional HOLD & AVERAGE at S1
    res = build_stock_analysis(
        symbol="LT",
        stock_snapshot=_base_stock("LT", "INFRA", 3500.0, mfm=0.05),
        technical_summary=_base_tech(
            ma_alignment="PULLBACK_UPTREND",
            dist_200=1.0,
            rsi14=41.0,
            rvol=0.9,
            cmf20=-0.02,
            rr=1.5,
            rs_60d=-1.0,
        ),
        support_zones=[{"label": "S1", "low": 3460.0, "high": 3520.0, "strength": 2}],
        resistance_zones=[],
        fundamentals=None,
        nse_info={},
    )
    assert res["scores"]["fundamental"] is None
    assert res["scores"]["fundamental_coverage_pct"] == 0
    assert 50 <= res["scores"]["potential"] <= 70
    assert res["verdict"] == "HOLD & AVERAGE"
    assert res["playbook"]["target_fair_value"] is None
    assert all(row["value"] == "—" for row in res["tabs"]["valuation"][:3])

    # Near-term EPS downgrade (>5%) or elevated pledge (14%) blocks Gate 1 -> HOLD — DO NOT ADD (without SELL)
    mod = _moderate_fundamentals(3500.0)
    mod["eps_revision_90d_pct"] = -6.5
    res_blocked = build_stock_analysis(
        symbol="LT",
        stock_snapshot=_base_stock("LT", "INFRA", 3500.0, mfm=0.05),
        technical_summary=_base_tech(dist_200=1.0, rsi14=41.0, cmf20=-0.02, rr=1.5),
        support_zones=[{"label": "S1", "low": 3460.0, "high": 3520.0, "strength": 2}],
        resistance_zones=[],
        fundamentals=mod,
        nse_info={"pledge_pct": 14.0, "governance_alerts": []},
    )
    assert res_blocked["verdict"] == "HOLD — DO NOT ADD"
    assert res_blocked["playbook"]["averaging"]["eligible"] is False


def test_sell_exit_override_and_breakdown():
    # Governance alert + >20% pledge + severe structural collapse triggers SELL / EXIT
    fund = _strong_fundamentals(1200.0)
    res = build_stock_analysis(
        symbol="SUNPHARMA",
        stock_snapshot=_base_stock("SUNPHARMA", "PHARMA", 1200.0, mfm=-0.4),
        technical_summary=_base_tech(
            ma_alignment="BEARISH_STACK",
            cross_state="DEATH_CROSS",
            dist_200=-22.0,
            slope_200=-1.5,
            rsi14=24.0,
            cmf20=-0.18,
            rr=0.8,
            rs_60d=-14.0,
        ),
        support_zones=[{"label": "S1", "low": 1100.0, "high": 1130.0, "strength": 2}],
        resistance_zones=[],
        fundamentals=fund,
        nse_info={
            "pledge_pct": 24.0,
            "governance_alerts": [
                {"date": "2026-12-01", "subject": "USFDA Import Alert at plant", "keyword": "import alert", "severity": "HIGH"}
            ],
        },
    )
    assert res["verdict"] == "SELL / EXIT"
    assert res["override_alert"] is not None
    assert res["red_flag_count"] >= 2
    assert res["valuation_summary"]["risk_rating"] == "HIGH"
    assert res["playbook"]["averaging"]["eligible"] is False


def test_bank_financials_sector_mode():
    assert detect_sector_mode("BANK") == "BANK_FINANCIALS"
    assert detect_sector_mode("FINANCIALS") == "BANK_FINANCIALS"
    assert detect_sector_mode("IT") == "NON_FINANCIAL"

    bank_fund = {
        "trailing_pe": 18.0,
        "forward_pe": 16.0,
        "price_to_book": 2.1,
        "dividend_yield_pct": 1.1,
        "payout_ratio_pct": 18.0,
        "beta": 0.92,
        "roe_pct": 17.5,
        "roa_pct": 2.2,
        "rev_growth_pct": 14.0,
        "fwd_eps_growth_pct": 15.0,
        "eps_revision_90d_pct": 2.4,
    }
    res = build_stock_analysis(
        symbol="ICICIBANK",
        stock_snapshot=_base_stock("ICICIBANK", "BANK", 1280.0, mfm=0.4),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 1240.0, "high": 1265.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 1340.0, "high": 1370.0, "strength": 2}],
        fundamentals=bank_fund,
        nse_info={"delivery_pct": 54.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    assert res["sector_mode"] == "BANK_FINANCIALS"
    val_keys = {r["key"]: r for r in res["tabs"]["valuation"]}
    assert val_keys["pb"]["label"] == "P/B vs Justified P/B"
    assert "Lender Mode" in val_keys["ev_ebitda"]["value"]
    assert res["valuation_summary"]["fair_value"] is not None


def test_yahoo_and_nse_parsers():
    yf_parsed = YahooFinanceClient._parse_quote_summary({
        "quoteSummary": {
            "result": [{
                "summaryDetail": {"trailingPE": {"raw": 24.5}, "forwardPE": {"raw": 21.0}, "marketCap": {"raw": 1000000}, "dividendYield": {"raw": 0.015}, "beta": {"raw": 0.9}},
                "defaultKeyStatistics": {"pegRatio": {"raw": 1.1}, "priceToBook": {"raw": 4.2}, "enterpriseToEbitda": {"raw": 12.0}},
                "financialData": {"returnOnEquity": {"raw": 0.22}, "returnOnAssets": {"raw": 0.14}, "freeCashflow": {"raw": 40000}, "operatingCashflow": {"raw": 60000}, "totalDebt": {"raw": 50000}, "totalCash": {"raw": 80000}, "ebitda": {"raw": 100000}, "targetMeanPrice": {"raw": 1500.0}},
                "incomeStatementHistory": {"incomeStatementHistory": [{"netIncome": {"raw": 50000}, "ebit": {"raw": 65000}, "interestExpense": {"raw": -5000}, "totalRevenue": {"raw": 300000}, "operatingIncome": {"raw": 65000}}]},
                "balanceSheetHistory": {"balanceSheetStatements": [{"totalAssets": {"raw": 400000}, "totalCurrentLiabilities": {"raw": 100000}}]},
                "earningsTrend": {"trend": [{"period": "0y", "growth": {"raw": 0.15}, "epsEstimate": {"current": {"raw": 52.0}, "90daysAgo": {"raw": 50.0}}}]},
            }]
        }
    })
    assert yf_parsed is not None
    assert yf_parsed["forward_pe"] == 21.0
    assert yf_parsed["fcf_yield_pct"] == 4.0
    assert yf_parsed["cfo_to_pat"] == 1.2
    assert yf_parsed["eps_revision_90d_pct"] == 4.0

    nse_parsed = NSEClient._parse_trade_and_corp_info(
        {"metadata": {"pdSymbolPe": "23.4", "pdSectorPe": "25.1"}},
        {"securityWiseDP": {"deliveryToTradedQuantity": "56.78", "deliveryQuantity": 1000, "quantityTraded": 1761}},
        [{"an_dt": "04-Dec-2026", "subject": "Resignation of Statutory Auditor due to pre-occupation"}],
        {"shareholdings_patterns": {"data": [{"Promoter & Promoter Group": "51.20", "Pledged": "12.5", "FII": "21.0", "DII": "18.5"}]}},
    )
    assert nse_parsed["delivery_pct"] == 56.78
    assert nse_parsed["symbol_pe"] == 23.4
    assert nse_parsed["pledge_pct"] == 12.5
    assert len(nse_parsed["governance_alerts"]) == 1


def test_main_endpoints_contract():
    import asyncio
    import time
    import main

    # Build 260 synthetic daily bars
    base_ts = 1700000000
    daily = []
    for i in range(260):
        c = 1200.0 + i * 0.5 + (8.0 if i % 10 < 5 else -6.0)
        daily.append({
            "time": base_ts + i * 86400,
            "open": c - 3.0,
            "high": c + 6.0,
            "low": c - 7.0,
            "close": c,
            "volume": 1000000 + (i % 5) * 100000,
        })

    # Seed caches so no live network call is needed
    main.daily_chart_cache["ICICIBANK"] = (time.monotonic(), daily)
    main.daily_chart_cache["^NSEI"] = (time.monotonic(), daily)
    main.fundamentals_cache["ICICIBANK"] = (time.monotonic(), _strong_fundamentals(1330.0))
    main.nse_stock_info_cache["ICICIBANK"] = (time.monotonic(), {"delivery_pct": 55.0, "pledge_pct": 0.0, "governance_alerts": []})
    main.participant_oi_cache = (time.monotonic(), {"fii_fut_long_pct": 51.0})

    orig_intraday = main.yahoo.fetch_intraday_chart

    async def _fake_intraday(_sym: str):
        return [{"time": daily[-1]["time"], "open": 1325.0, "high": 1335.0, "low": 1322.0, "close": 1330.0, "volume": 500000}]

    main.yahoo.fetch_intraday_chart = _fake_intraday
    try:
        chart_res = asyncio.run(main.get_stock_chart("ICICIBANK"))
        assert "resistance_zones" in chart_res
        assert "technical_summary" in chart_res
        assert "atr14" in chart_res["technical_summary"]
        assert "risk_reward" in chart_res["technical_summary"]

        analysis_res = asyncio.run(main.get_stock_analysis("ICICIBANK"))
        assert analysis_res["symbol"] == "ICICIBANK"
        assert analysis_res["sector_mode"] == "BANK_FINANCIALS"
        for key in ("verdict", "verdict_subtitle", "thesis", "scores", "valuation_summary", "playbook", "levels", "tabs", "red_flag_count"):
            assert key in analysis_res
    finally:
        main.yahoo.fetch_intraday_chart = orig_intraday


def test_cors_headers_for_render_and_trailing_slash_env():
    import os
    import time
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import main

    client = TestClient(main.app)
    render_origin = "https://nifty50-follow-the-money-1.onrender.com"

    # Preflight OPTIONS and GET for Render frontend origin on snapshot and stock popup endpoints
    for path in (
        "/api/snapshot",
        "/api/stocks/RELIANCE/analysis",
        "/api/stocks/RELIANCE/chart?range=6m&interval=1d",
    ):
        preflight = client.options(
            path,
            headers={
                "Origin": render_origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert preflight.status_code == 200, f"Preflight failed for {path}: {preflight.text}"
        assert preflight.headers.get("access-control-allow-origin") == render_origin

    snap_resp = client.get("/api/snapshot", headers={"Origin": render_origin})
    assert snap_resp.status_code == 200
    assert snap_resp.headers.get("access-control-allow-origin") == render_origin

    # Seed caches for GET stock popup endpoints so no live network call is made
    daily = [
        {
            "time": 1700000000 + i * 86400,
            "open": 1200.0 + i,
            "high": 1208.0 + i,
            "low": 1195.0 + i,
            "close": 1203.0 + i,
            "volume": 1000000,
        }
        for i in range(60)
    ]
    main.daily_chart_cache["ICICIBANK"] = (time.monotonic(), daily)
    main.daily_chart_cache["^NSEI"] = (time.monotonic(), daily)
    main.fundamentals_cache["ICICIBANK"] = (time.monotonic(), _strong_fundamentals(1262.0))
    main.nse_stock_info_cache["ICICIBANK"] = (time.monotonic(), {"delivery_pct": 55.0, "pledge_pct": 0.0, "governance_alerts": []})
    main.participant_oi_cache = (time.monotonic(), {"fii_fut_long_pct": 51.0})

    orig_intraday = main.yahoo.fetch_intraday_chart

    async def _fake_intraday(_sym: str):
        return [{"time": daily[-1]["time"], "open": 1258.0, "high": 1265.0, "low": 1255.0, "close": 1262.0, "volume": 400000}]

    main.yahoo.fetch_intraday_chart = _fake_intraday
    try:
        chart_resp = client.get(
            "/api/stocks/ICICIBANK/chart?range=6m&interval=1d",
            headers={"Origin": render_origin},
        )
        assert chart_resp.status_code == 200
        assert chart_resp.headers.get("access-control-allow-origin") == render_origin

        analysis_resp = client.get(
            "/api/stocks/ICICIBANK/analysis",
            headers={"Origin": render_origin},
        )
        assert analysis_resp.status_code == 200
        assert analysis_resp.headers.get("access-control-allow-origin") == render_origin
    finally:
        main.yahoo.fetch_intraday_chart = orig_intraday

    # Localhost remains allowed, and untrusted origins are rejected
    local_resp = client.get("/api/snapshot", headers={"Origin": "http://localhost:5173"})
    assert local_resp.status_code == 200
    assert local_resp.headers.get("access-control-allow-origin") == "http://localhost:5173"

    evil_origin = "https://nifty50-follow-the-money-1.onrender.com.evil.com"
    evil_get = client.get("/api/snapshot", headers={"Origin": evil_origin})
    assert evil_get.status_code == 200
    assert evil_get.headers.get("access-control-allow-origin") is None
    evil_opt = client.options(
        "/api/snapshot",
        headers={"Origin": evil_origin, "Access-Control-Request-Method": "GET"},
    )
    assert evil_opt.status_code == 400
    assert evil_opt.headers.get("access-control-allow-origin") is None

    # Trailing-slash & whitespace stripping via CORS_ALLOWED_ORIGINS env var
    prev_origins = os.environ.get("CORS_ALLOWED_ORIGINS")
    prev_regex = os.environ.get("CORS_ALLOWED_ORIGIN_REGEX")
    try:
        os.environ["CORS_ALLOWED_ORIGINS"] = " https://custom-ui.example.com/ , http://localhost:5173/// , "
        os.environ["CORS_ALLOWED_ORIGIN_REGEX"] = ""

        custom_app = FastAPI()
        origins, regex = main.configure_cors(custom_app)
        assert origins == ["https://custom-ui.example.com", "http://localhost:5173"]
        assert regex is None

        @custom_app.get("/api/ping")
        def _ping():
            return {"ok": True}

        custom_client = TestClient(custom_app)
        opt_custom = custom_client.options(
            "/api/ping",
            headers={
                "Origin": "https://custom-ui.example.com",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert opt_custom.status_code == 200
        assert opt_custom.headers.get("access-control-allow-origin") == "https://custom-ui.example.com"

        get_custom = custom_client.get(
            "/api/ping",
            headers={"Origin": "https://custom-ui.example.com"},
        )
        assert get_custom.status_code == 200
        assert get_custom.headers.get("access-control-allow-origin") == "https://custom-ui.example.com"

        # With regex explicitly cleared, Render origin is not matched unless listed
        get_render_disabled = custom_client.get(
            "/api/ping",
            headers={"Origin": render_origin},
        )
        assert get_render_disabled.headers.get("access-control-allow-origin") is None
    finally:
        if prev_origins is None:
            os.environ.pop("CORS_ALLOWED_ORIGINS", None)
        else:
            os.environ["CORS_ALLOWED_ORIGINS"] = prev_origins
        if prev_regex is None:
            os.environ.pop("CORS_ALLOWED_ORIGIN_REGEX", None)
        else:
            os.environ["CORS_ALLOWED_ORIGIN_REGEX"] = prev_regex


def test_yahoo_quote_summary_eps_trend_and_zero_placeholder():
    # Valid epsTrend on 0y populates eps_revision_90d_pct; missing history yields None for opm_delta_bps
    parsed = YahooFinanceClient._parse_quote_summary({
        "quoteSummary": {
            "result": [{
                "summaryDetail": {"trailingPE": {"raw": 22.0}},
                "financialData": {"operatingMargins": {"raw": 0.12}},
                "earningsTrend": {
                    "trend": [
                        {"period": "0q", "epsTrend": {"current": {"raw": 13.0}, "90daysAgo": {"raw": 12.5}}},
                        {"period": "0y", "growth": {"raw": 0.1}, "epsTrend": {"current": {"raw": 38.2}, "90daysAgo": {"raw": 33.27}}},
                    ]
                },
            }]
        }
    })
    assert parsed is not None
    assert parsed["opm_pct"] == 12.0
    assert parsed["opm_delta_bps"] is None
    assert parsed["eps_revision_90d_pct"] == round(((38.2 - 33.27) / 33.27) * 100.0, 2)

    # Zeroed annual placeholder on 0y falls back to 0q instead of emitting -100%
    parsed_zero = YahooFinanceClient._parse_quote_summary({
        "quoteSummary": {
            "result": [{
                "summaryDetail": {"trailingPE": {"raw": 18.8}},
                "earningsTrend": {
                    "trend": [
                        {"period": "0q", "epsTrend": {"current": {"raw": 12.955}, "90daysAgo": {"raw": 12.915}}},
                        {"period": "0y", "epsTrend": {"current": {"raw": 0.0}, "90daysAgo": {"raw": 56.4}}},
                    ]
                },
            }]
        }
    })
    assert parsed_zero is not None
    assert parsed_zero["eps_revision_90d_pct"] == round(((12.955 - 12.915) / 12.915) * 100.0, 2)


def test_yahoo_timeseries_and_screener_parsers():
    ts_payload = {
        "timeseries": {
            "result": [
                {
                    "meta": {"type": ["annualTotalRevenue"]},
                    "annualTotalRevenue": [
                        {"asOfDate": "2023-03-31", "reportedValue": {"raw": 1000.0}},
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 1100.0}},
                        {"asOfDate": "2025-03-31", "reportedValue": {"raw": 1210.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 1331.0}},
                    ],
                },
                {
                    "meta": {"type": ["annualOperatingIncome"]},
                    "annualOperatingIncome": [
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 198.0}},
                        {"asOfDate": "2025-03-31", "reportedValue": {"raw": 242.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 292.82}},
                    ],
                },
                {
                    "meta": {"type": ["annualNetIncome"]},
                    "annualNetIncome": [
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 100.0}},
                        {"asOfDate": "2025-03-31", "reportedValue": {"raw": 120.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 144.0}},
                    ],
                },
                {
                    "meta": {"type": ["annualEBIT"]},
                    "annualEBIT": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 250.0}}],
                },
                {
                    "meta": {"type": ["annualEBITDA"]},
                    "annualEBITDA": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 320.0}}],
                },
                {
                    "meta": {"type": ["annualInterestExpense"]},
                    "annualInterestExpense": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": -25.0}}],
                },
                {
                    "meta": {"type": ["annualTotalAssets"]},
                    "annualTotalAssets": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 1500.0}}],
                },
                {
                    "meta": {"type": ["annualCurrentLiabilities"]},
                    "annualCurrentLiabilities": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 500.0}}],
                },
                {
                    "meta": {"type": ["annualTotalDebt"]},
                    "annualTotalDebt": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 400.0}}],
                },
                {
                    "meta": {"type": ["annualCashAndCashEquivalents"]},
                    "annualCashAndCashEquivalents": [{"asOfDate": "2026-03-31", "reportedValue": {"raw": 80.0}}],
                },
                {
                    "meta": {"type": ["annualOperatingCashFlow"]},
                    "annualOperatingCashFlow": [
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 110.0}},
                        {"asOfDate": "2025-03-31", "reportedValue": {"raw": 144.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 180.0}},
                    ],
                },
                {
                    "meta": {"type": ["annualFreeCashFlow"]},
                    "annualFreeCashFlow": [
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 30.0}},
                        {"asOfDate": "2025-03-31", "reportedValue": {"raw": -10.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 60.0}},
                    ],
                },
                {
                    "meta": {"type": ["annualOrdinarySharesNumber"]},
                    "annualOrdinarySharesNumber": [
                        {"asOfDate": "2024-03-31", "reportedValue": {"raw": 100.0}},
                        {"asOfDate": "2026-03-31", "reportedValue": {"raw": 98.0}},
                    ],
                },
                {
                    "meta": {"type": ["quarterlyPeRatio"]},
                    "quarterlyPeRatio": [{"asOfDate": "2026-09-30", "reportedValue": {"raw": 21.5}}],
                },
                {
                    "meta": {"type": ["trailingEnterprisesValueEBITDARatio"]},
                    "trailingEnterprisesValueEBITDARatio": [{"asOfDate": "2026-11-23", "reportedValue": {"raw": 9.8}}],
                },
            ]
        }
    }
    ts_parsed = YahooFinanceClient._parse_timeseries_fundamentals(ts_payload)
    assert ts_parsed is not None
    assert ts_parsed["roce_pct"] == 25.0
    assert ts_parsed["icr"] == 10.0
    assert ts_parsed["opm_pct"] == 22.0
    assert ts_parsed["opm_delta_bps"] == 200.0
    assert ts_parsed["cfo_to_pat"] == 1.25
    assert ts_parsed["fcf_positive_years"] == 2
    assert ts_parsed["fcf_total_years"] == 3
    assert ts_parsed["net_debt_to_ebitda"] == 1.0
    # Cash: latest annual balance-sheet figure (80 raw INR -> 0.0 Cr at this toy scale),
    # dated so the UI can show which statement it came from.
    assert ts_parsed["cash_cr"] == 0.0
    assert ts_parsed["cash_as_of"] == "2026-03-31"
    assert ts_parsed["rev_growth_pct"] == 10.0
    assert ts_parsed["rev_cagr_3y_pct"] == 10.0
    assert ts_parsed["eps_cagr_3y_pct"] == 20.0
    assert ts_parsed["trailing_pe"] == 21.5
    assert ts_parsed["ev_to_ebitda"] == 9.8

    screener_html = """
    <ul id="top-ratios">
      <li><span class="name">Market Cap</span><span class="value">₹ <span class="number">2,00,000</span> Cr.</span></li>
      <li><span class="name">Current Price</span><span class="value">₹ <span class="number">1,000</span></span></li>
      <li><span class="name">Stock P/E</span><span class="value"><span class="number">20.5</span></span></li>
      <li><span class="name">Book Value</span><span class="value">₹ <span class="number">400</span></span></li>
      <li><span class="name">Dividend Yield</span><span class="value"><span class="number">1.45</span> %</span></li>
      <li><span class="name">ROCE</span><span class="value"><span class="number">19.2</span> %</span></li>
      <li><span class="name">ROE</span><span class="value"><span class="number">16.8</span> %</span></li>
    </ul>
    <table class="ranges-table"><tr><th>Compounded Sales Growth</th></tr><tr><td>3 Years:</td><td>14%</td></tr><tr><td>TTM:</td><td>18%</td></tr></table>
    <table class="ranges-table"><tr><th>Compounded Profit Growth</th></tr><tr><td>3 Years:</td><td>16%</td></tr></table>
    <section id="shareholding">
      <table><tbody>
        <tr><td>Promoters&nbsp;+</td><td>50.10%</td><td>50.44%</td></tr>
        <tr><td>FIIs&nbsp;+</td><td>18.00%</td><td>17.50%</td></tr>
        <tr><td>DIIs&nbsp;+</td><td>20.00%</td><td>21.25%</td></tr>
      </tbody></table>
    </section>
    """
    scr_parsed = YahooFinanceClient._parse_screener_html(screener_html)
    assert scr_parsed is not None
    assert scr_parsed["market_cap"] == 2_000_000_000_000.0
    assert scr_parsed["trailing_pe"] == 20.5
    assert scr_parsed["price_to_book"] == 2.5
    assert scr_parsed["dividend_yield_pct"] == 1.45
    assert scr_parsed["roce_pct"] == 19.2
    assert scr_parsed["roe_pct"] == 16.8
    assert scr_parsed["rev_growth_pct"] == 18.0
    assert scr_parsed["rev_cagr_3y_pct"] == 14.0
    assert scr_parsed["eps_cagr_3y_pct"] == 16.0
    assert scr_parsed["insider_pct"] == 50.44
    assert scr_parsed["fii_pct"] == 17.5
    assert scr_parsed["dii_pct"] == 21.25
    assert scr_parsed["institution_pct"] == 38.75


def test_fetch_stock_fundamentals_fallback_merge():
    import asyncio

    client = YahooFinanceClient()

    async def _fail_qs(_ticker: str):
        return None

    async def _ok_ts(_ticker: str):
        return {
            "trailing_pe": 21.5,
            "ev_to_ebitda": 9.8,
            "roce_pct": 14.5,
            "icr": 6.2,
            "opm_pct": 15.0,
            "opm_delta_bps": 45.0,
            "free_cash_flow": 40_000_000_000.0,
            "cfo_to_pat": 1.15,
            "cfo_to_pat_3y": 1.1,
            "fcf_positive_years": 3,
            "fcf_total_years": 3,
            "net_debt_to_ebitda": 1.1,
            "rev_growth_pct": 12.0,
            "rev_cagr_3y_pct": 11.0,
            "eps_cagr_3y_pct": 14.0,
            "share_count_cagr_pct": -0.2,
        }

    async def _ok_scr(_symbol: str):
        return {
            "market_cap": 1_000_000_000_000.0,
            "trailing_pe": 22.0,
            "price_to_book": 2.4,
            "dividend_yield_pct": 1.1,
            "roe_pct": 15.5,
            "insider_pct": 50.2,
            "fii_pct": 18.0,
            "dii_pct": 21.0,
            "institution_pct": 39.0,
        }

    client._fetch_quote_summary = _fail_qs
    client._fetch_timeseries_fundamentals = _ok_ts
    client._fetch_screener_fundamentals = _ok_scr
    try:
        merged = asyncio.run(client.fetch_stock_fundamentals("RELIANCE"))
    finally:
        asyncio.run(client.close())

    assert merged is not None
    assert merged["trailing_pe"] == 21.5
    assert merged["ev_to_ebitda"] == 9.8
    assert merged["fcf_yield_pct"] == 4.0
    assert merged["dividend_yield_pct"] == 1.1
    assert merged["roce_pct"] == 14.5

    analysis = build_stock_analysis(
        symbol="RELIANCE",
        stock_snapshot=_base_stock("RELIANCE", "ENERGY", 1340.0, mfm=0.25),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 1300.0, "high": 1325.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 1400.0, "high": 1430.0, "strength": 2}],
        fundamentals=merged,
        nse_info={"governance_alerts": []},
    )
    assert analysis["scores"]["fundamental_coverage_pct"] >= 50
    val_rows = {r["key"]: r["value"] for r in analysis["tabs"]["valuation"]}
    assert val_rows["pe"] != "—"
    assert val_rows["ev_ebitda"] == "9.80x"
    bs_rows = {r["key"]: r["value"] for r in analysis["tabs"]["balance_sheet"]}
    assert "FII 18.00%" in bs_rows["institutional_own"]
    assert "DII 21.00%" in bs_rows["institutional_own"]


def test_fundamentals_cache_does_not_cache_none():
    import asyncio
    import time
    import main

    daily = [
        {
            "time": 1700000000 + i * 86400,
            "open": 1300.0 + i,
            "high": 1310.0 + i,
            "low": 1295.0 + i,
            "close": 1305.0 + i,
            "volume": 1000000,
        }
        for i in range(60)
    ]
    main.daily_chart_cache["RELIANCE"] = (time.monotonic(), daily)
    main.daily_chart_cache["^NSEI"] = (time.monotonic(), daily)
    main.nse_stock_info_cache["RELIANCE"] = (time.monotonic(), {"governance_alerts": []})
    main.participant_oi_cache = (time.monotonic(), {"fii_fut_long_pct": 50.0})
    main.fundamentals_cache.pop("RELIANCE", None)

    orig_intraday = main.yahoo.fetch_intraday_chart
    orig_fund = main.yahoo.fetch_stock_fundamentals
    calls = {"count": 0}

    async def _fake_intraday(_sym: str):
        return [{"time": daily[-1]["time"], "open": 1350.0, "high": 1360.0, "low": 1345.0, "close": 1355.0, "volume": 400000}]

    async def _flaky_fund(_sym: str):
        calls["count"] += 1
        if calls["count"] == 1:
            return None
        return _strong_fundamentals(1355.0)

    main.yahoo.fetch_intraday_chart = _fake_intraday
    main.yahoo.fetch_stock_fundamentals = _flaky_fund
    try:
        res1 = asyncio.run(main.get_stock_analysis("RELIANCE"))
        assert res1["scores"]["fundamental_coverage_pct"] == 0
        assert "RELIANCE" not in main.fundamentals_cache

        res2 = asyncio.run(main.get_stock_analysis("RELIANCE"))
        assert calls["count"] == 2
        assert res2["scores"]["fundamental_coverage_pct"] > 50
        assert main.fundamentals_cache.get("RELIANCE", (0.0, None))[1] is not None
    finally:
        main.yahoo.fetch_intraday_chart = orig_intraday
        main.yahoo.fetch_stock_fundamentals = orig_fund
        main.fundamentals_cache.pop("RELIANCE", None)


def test_cash_definition_prefers_annual_balance_sheet():
    """One cash definition: dated annual balance-sheet cash wins over
    Yahoo's current totalCash; the fallback is used only when the annual
    figure is absent. (Regression: two different cash numbers were shown.)"""
    import asyncio

    async def _run():
        client = YahooFinanceClient()

        async def _ok_qs(_ticker: str):
            return {"cash_cr": 1820.0, "trailing_pe": 20.0}

        async def _ok_ts(_ticker: str):
            return {"cash_cr": 3050.0, "cash_as_of": "2026-03-31", "roce_pct": 20.0}

        async def _fail_scr(_symbol: str):
            return None

        client._fetch_quote_summary = _ok_qs
        client._fetch_timeseries_fundamentals = _ok_ts
        client._fetch_screener_fundamentals = _fail_scr
        try:
            merged = await client.fetch_stock_fundamentals("DIVISLAB")
        finally:
            await client.close()
        return merged

    merged = asyncio.run(_run())
    assert merged is not None
    assert merged["cash_cr"] == 3050.0
    assert merged["cash_as_of"] == "2026-03-31"
    assert merged["cash_source"] == "Latest annual balance sheet"

    async def _run_fallback():
        client = YahooFinanceClient()

        async def _ok_qs(_ticker: str):
            return {"cash_cr": 1820.0, "trailing_pe": 20.0}

        async def _no_ts(_ticker: str):
            return {"roce_pct": 20.0}

        async def _fail_scr(_symbol: str):
            return None

        client._fetch_quote_summary = _ok_qs
        client._fetch_timeseries_fundamentals = _no_ts
        client._fetch_screener_fundamentals = _fail_scr
        try:
            merged = await client.fetch_stock_fundamentals("DIVISLAB")
        finally:
            await client.close()
        return merged

    merged = asyncio.run(_run_fallback())
    assert merged is not None
    assert merged["cash_cr"] == 1820.0
    assert merged["cash_source"] == "Yahoo totalCash (current)"


def test_deals_summary_and_insider_sast_integration():
    res = build_stock_analysis(
        symbol="TCS",
        stock_snapshot=_base_stock("TCS", "IT", 4000.0, mfm=0.25),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 3880.0, "high": 3940.0, "strength": 3}],
        resistance_zones=[],
        fundamentals=_strong_fundamentals(4000.0),
        nse_info={"delivery_pct": 55.0, "governance_alerts": []},
        symbol_deals={
            "bulk_deals": [
                {"kind": "BULK", "symbol": "TCS", "date": "2026-12-04", "client": "Fund A", "side": "BUY", "quantity": 100000, "price": 4000.0, "value_cr": 40.0}
            ],
            "block_deals": [],
            "insider_deals": [
                {"kind": "INSIDER", "symbol": "TCS", "date": "2026-12-03", "client": "Promoter Trust", "role": "Promoter", "side": "BUY", "quantity": 25000, "price": 4000.0, "value_cr": 10.0}
            ],
            "sast_deals": [],
        },
    )
    ds = res["deals_summary"]
    assert ds["total_count"] == 2
    assert ds["bulk_count"] == 1
    assert ds["insider_count"] == 1
    assert ds["net_buy_cr"] == 50.0
    assert ds["net_value_cr"] == 50.0
    assert ds["promoter_activity"] == "NET_ACCUMULATION"
    assert ds["latest_deal_date"] == "2026-12-04"
    assert any(r["key"] == "deals_activity" for r in res["tabs"]["flow_technicals"])


def test_matched_transfer_pair_excluded_from_deal_flow():
    """The Valiant-style matched block pair must not inflate gross buy/sell."""
    res = build_stock_analysis(
        symbol="DIVISLAB",
        stock_snapshot=_base_stock("DIVISLAB", "PHARMA", 12905.0, mfm=0.2),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 12650.0, "high": 12800.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 13060.0, "high": 13100.0, "strength": 2}],
        fundamentals=_strong_fundamentals(12905.0),
        nse_info={"delivery_pct": 55.0, "governance_alerts": []},
        symbol_deals={
            "bulk_deals": [],
            "block_deals": [
                {"kind": "BLOCK", "symbol": "DIVISLAB", "date": "2026-12-24", "client": "VALIANT CAPITAL MASTER FUND L P", "side": "BUY", "quantity": 68025, "price": 12888.0, "value_cr": 87.67},
                {"kind": "BLOCK", "symbol": "DIVISLAB", "date": "2026-12-24", "client": "VALIANT MAURITIUS PARTNERS LIMITED", "side": "SELL", "quantity": 68025, "price": 12888.0, "value_cr": 87.67},
            ],
            "insider_deals": [],
            "sast_deals": [],
        },
    )
    ds = res["deals_summary"]
    assert ds["transfer_count"] == 2
    assert ds["transfer_value_cr"] == 175.34
    assert ds["net_buy_cr"] == 0.0
    assert ds["net_sell_cr"] == 0.0
    assert ds["net_value_cr"] == 0.0
    assert all(d.get("is_transfer") for d in res["block_deals"])


def test_balance_sheet_shows_single_cash_definition():
    """One cash number, labelled with its source/as-of — never two."""
    fund = _strong_fundamentals(4000.0)
    fund["cash_cr"] = 3050.0
    fund["cash_as_of"] = "2026-03-31"
    fund["cash_source"] = "Latest annual balance sheet"
    res = build_stock_analysis(
        symbol="TCS",
        stock_snapshot=_base_stock("TCS", "IT", 4000.0, mfm=0.5),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 3880.0, "high": 3940.0, "strength": 3}],
        resistance_zones=[],
        fundamentals=fund,
        nse_info={"delivery_pct": 58.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    cash_rows = [r for r in res["tabs"]["balance_sheet"] if r["key"] == "cash_equivalents"]
    assert len(cash_rows) == 1
    assert "3,050" in cash_rows[0]["value"]
    assert "2026-03-31" in cash_rows[0]["value"]
    assert "Latest annual balance sheet" in (cash_rows[0].get("note") or "")


def test_playbook_position_size_is_consistent():
    """Position value (deployed) and capital at risk (loss at stop) are
    different numbers and must satisfy the sizing identities."""
    res = build_stock_analysis(
        symbol="TCS",
        stock_snapshot=_base_stock("TCS", "IT", 4000.0, mfm=0.5),
        technical_summary=_base_tech(),
        support_zones=[{"label": "S1", "low": 3880.0, "high": 3940.0, "strength": 3}],
        resistance_zones=[{"label": "R1", "low": 4180.0, "high": 4240.0, "strength": 2}],
        fundamentals=_strong_fundamentals(4000.0),
        nse_info={"delivery_pct": 58.0, "pledge_pct": 0.0, "governance_alerts": []},
    )
    ps = res["playbook"]["position_size"]
    assert ps is not None
    assert ps["qty"] > 0
    assert ps["capital_at_risk"] <= ps["risk_budget"]
    assert ps["position_value"] + ps["cash_remaining"] == ps["capital"]
    assert ps["entry"] == res["playbook"]["target_r1"]
    assert ps["stop"] == res["playbook"]["hard_stop"]


if __name__ == "__main__":
    test_invest_verdict()
    test_hold_and_average_verdict()
    test_dip_below_200dma_is_accumulate_not_sell()
    test_hold_wait_for_s1_verdict()
    test_missing_fundamentals_and_hold_do_not_add()
    test_sell_exit_override_and_breakdown()
    test_bank_financials_sector_mode()
    test_yahoo_and_nse_parsers()
    test_main_endpoints_contract()
    test_cors_headers_for_render_and_trailing_slash_env()
    test_yahoo_quote_summary_eps_trend_and_zero_placeholder()
    test_yahoo_timeseries_and_screener_parsers()
    test_fetch_stock_fundamentals_fallback_merge()
    test_cash_definition_prefers_annual_balance_sheet()
    test_fundamentals_cache_does_not_cache_none()
    test_deals_summary_and_insider_sast_integration()
    test_matched_transfer_pair_excluded_from_deal_flow()
    test_balance_sheet_shows_single_cash_definition()
    test_playbook_position_size_is_consistent()
    print("ALL STOCK ADVISOR TESTS PASSED")
