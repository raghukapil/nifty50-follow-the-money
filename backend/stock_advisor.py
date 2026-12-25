"""Institutional equity research & technical-flow scoring engine for Stock Detail Popup."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from nse_client import dedupe_deals, mark_transfer_pairs, normalize_deal_record
from position_size import DEFAULT_CAPITAL, DEFAULT_RISK_PCT, compute_position_size

IST = timezone(timedelta(hours=5, minutes=30))

BANK_FINANCIAL_SECTORS = {
    "BANK",
    "BANKS",
    "FINANCIALS",
    "PSU & BANKS",
    "NBFC & LENDING",
    "INSURANCE & CARDS",
    "LARGE PSU",
    "MID PSU",
}

SIGNAL_SCORE = {"INVEST": 100.0, "HOLD": 62.0, "SELL": 20.0}


def detect_sector_mode(sector: str) -> str:
    norm = (sector or "").strip().upper()
    if norm in BANK_FINANCIAL_SECTORS or any(tok in norm for tok in ("BANK", "FINANCIAL", "NBFC", "INSURANCE")):
        return "BANK_FINANCIALS"
    return "NON_FINANCIAL"


def _fmt_num(val: Optional[float], suffix: str = "", decimals: int = 2, signed: bool = False) -> str:
    if val is None:
        return "—"
    fmt = f"{{:{'+' if signed else ''}.{decimals}f}}"
    return f"{fmt.format(val)}{suffix}"


def _fmt_inr(val: Optional[float]) -> str:
    if val is None:
        return "—"
    return f"₹{val:,.2f}"


def _pair_str(left: str, right: str, sep: str = " / ", left_label: str = "", right_label: str = "") -> str:
    if left == "—" and right == "—":
        return "—"
    l_part = f"{left_label}{left}" if left_label else left
    r_part = f"{right_label}{right}" if right_label else right
    return f"{l_part}{sep}{r_part}"


def _row(
    key: str,
    label: str,
    value: str,
    benchmark: str,
    signal: str,
    source: str,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    item: Dict[str, Any] = {
        "key": key,
        "label": label,
        "value": value,
        "benchmark": benchmark,
        "signal": signal,
        "source": source,
    }
    if note:
        item["note"] = note
    return item


def _eval_threshold(
    val: Optional[float],
    invest_cond: bool,
    hold_cond: bool,
) -> str:
    if val is None:
        return "NEUTRAL"
    if invest_cond:
        return "INVEST"
    if hold_cond:
        return "HOLD"
    return "SELL"


def _weighted_avg(pairs: List[Tuple[Optional[str], float]]) -> Tuple[Optional[int], int]:
    """Compute weighted 0-100 score across non-NEUTRAL signals plus coverage %."""
    total_w = sum(w for _, w in pairs)
    active = [(SIGNAL_SCORE[sig], w) for sig, w in pairs if sig in SIGNAL_SCORE]
    if not active or total_w <= 0:
        return None, 0
    active_w = sum(w for _, w in active)
    score = sum(s * w for s, w in active) / active_w
    coverage = round((active_w / total_w) * 100)
    return round(score), coverage


def _compute_technical_score(
    stock: Dict[str, Any],
    tech: Dict[str, Any],
    support_zones: List[Dict[str, Any]],
    sector_flow_cr: Optional[float],
    fii_fut_long_pct: Optional[float],
    stock_bulk_deals: List[Dict[str, Any]],
    stock_block_deals: List[Dict[str, Any]],
    delivery_pct: Optional[float],
    stock_insider_deals: Optional[List[Dict[str, Any]]] = None,
    stock_sast_deals: Optional[List[Dict[str, Any]]] = None,
) -> int:
    price = float(stock.get("price") or 0.0)
    ma_align = tech.get("ma_alignment") or "MIXED"
    cross_state = tech.get("cross_state") or "NEUTRAL"
    dist_200 = tech.get("dist_200_pct")
    rs_60 = tech.get("rs_60d")
    rr = tech.get("risk_reward")
    dd_52w = tech.get("drawdown_52w_pct")
    rsi14 = tech.get("rsi14")
    rvol = tech.get("rvol")
    cmf20 = tech.get("cmf20")
    mfm = stock.get("mfm")

    # 1. Trend & MA Regime (30 pts)
    trend_pts = 15.0
    if ma_align == "BULLISH_STACK":
        trend_pts = 27.0
    elif ma_align == "PULLBACK_UPTREND":
        trend_pts = 21.0
    elif ma_align == "BEARISH_STACK":
        trend_pts = 6.0

    if cross_state == "GOLDEN_CROSS":
        trend_pts += 2.0
    elif cross_state == "DEATH_CROSS":
        trend_pts -= 4.0

    if rs_60 is not None:
        if rs_60 > 2.0:
            trend_pts += 2.0
        elif rs_60 < -6.0:
            trend_pts -= 3.0

    if dist_200 is not None and dist_200 < -8.0:
        trend_pts -= 4.0
    trend_pts = max(0.0, min(30.0, trend_pts))

    # 2. Support, Volatility & Risk/Reward (25 pts)
    sr_pts = 12.5
    if rr is not None:
        if rr >= 2.2:
            sr_pts = 22.0
        elif rr >= 1.8:
            sr_pts = 17.5
        elif rr >= 1.2:
            sr_pts = 12.0
        else:
            sr_pts = 6.0

    in_support = any(
        float(z.get("low", 0)) <= price <= float(z.get("high", 0)) * 1.02
        for z in support_zones[:2]
    )
    if in_support:
        sr_pts += 3.0
    if dd_52w is not None and dd_52w < -25.0:
        sr_pts -= 3.0
    sr_pts = max(0.0, min(25.0, sr_pts))

    # 3. Momentum & Participation (25 pts)
    mom_pts = 12.5
    if rsi14 is not None:
        if 50.0 <= rsi14 <= 68.0:
            mom_pts += 5.0
        elif 35.0 <= rsi14 < 50.0:
            mom_pts += 1.5
        elif rsi14 > 75.0:
            mom_pts -= 2.5
        elif rsi14 < 30.0:
            mom_pts -= 3.5

    if rvol is not None:
        if rvol >= 1.3 and (mfm or 0.0) >= 0:
            mom_pts += 4.0
        elif rvol >= 1.5 and (mfm or 0.0) < -0.3:
            mom_pts -= 5.0

    if delivery_pct is not None:
        if delivery_pct >= 50.0:
            mom_pts += 3.5
        elif delivery_pct < 30.0:
            mom_pts -= 2.0
    mom_pts = max(0.0, min(25.0, mom_pts))

    # 4. Money Flow & Institutional Overlay (20 pts)
    flow_pts = 10.0
    if cmf20 is not None:
        if cmf20 >= 0.08:
            flow_pts += 5.0
        elif cmf20 >= 0.0:
            flow_pts += 2.0
        elif cmf20 <= -0.10:
            flow_pts -= 5.0

    if mfm is not None:
        if mfm >= 0.25:
            flow_pts += 2.5
        elif mfm <= -0.35:
            flow_pts -= 2.5

    if sector_flow_cr is not None:
        flow_pts += 1.5 if sector_flow_cr >= 0 else -1.5

    if fii_fut_long_pct is not None:
        if fii_fut_long_pct > 45.0:
            flow_pts += 1.0
        elif fii_fut_long_pct < 30.0:
            flow_pts -= 1.5

    all_deals = stock_bulk_deals + stock_block_deals + (stock_insider_deals or []) + (stock_sast_deals or [])
    has_buy_deal = any("BUY" in str(d.get("side") or d.get("buySell") or "").upper() for d in all_deals)
    has_sell_deal = any("SELL" in str(d.get("side") or d.get("buySell") or "").upper() for d in all_deals)
    if has_buy_deal and not has_sell_deal:
        flow_pts += 1.5
    elif has_sell_deal and not has_buy_deal:
        flow_pts -= 2.0

    flow_pts = max(0.0, min(20.0, flow_pts))
    return round(trend_pts + sr_pts + mom_pts + flow_pts)


def _compute_lt_tech_score(
    stock: Dict[str, Any],
    tech: Dict[str, Any],
    support_zones: List[Dict[str, Any]],
    delivery_pct: Optional[float],
) -> int:
    """Compute 3-5 year accumulation & long-term trend score (healthy dips score positively)."""
    price = float(stock.get("price") or 0.0)
    dist_200 = tech.get("dist_200_pct")
    slope_200 = tech.get("slope_200_pct")
    dd_52w = tech.get("drawdown_52w_pct")
    cmf20 = tech.get("cmf20")
    rs_60 = tech.get("rs_60d")

    score = 50.0

    if slope_200 is not None:
        if slope_200 >= 0.0:
            score += 8.0
        elif slope_200 >= -0.5:
            score += 2.0
        elif slope_200 < -1.0:
            score -= 12.0

    if dist_200 is not None:
        if -10.0 <= dist_200 <= 4.0:
            score += 8.0
        elif 4.0 < dist_200 <= 16.0:
            score += 5.0
        elif -20.0 < dist_200 < -10.0:
            score += 3.0
        elif dist_200 > 25.0:
            score -= 4.0
        elif dist_200 <= -20.0:
            score -= 14.0

    if dd_52w is not None:
        if -22.0 <= dd_52w <= -5.0:
            score += 7.0
        elif dd_52w > -5.0:
            score += 3.0
        elif -35.0 < dd_52w < -22.0:
            score += 2.0
        elif dd_52w <= -35.0:
            score -= 12.0

    in_support = any(
        float(z.get("low", 0)) * 0.98 <= price <= float(z.get("high", 0)) * 1.02
        for z in support_zones[:2]
    )
    if in_support:
        score += 6.0

    if cmf20 is not None:
        if cmf20 >= 0.05:
            score += 7.0
        elif cmf20 >= -0.08:
            score += 2.0
        elif cmf20 <= -0.15:
            score -= 10.0

    if delivery_pct is not None and delivery_pct >= 50.0:
        score += 4.0

    if rs_60 is not None:
        if rs_60 >= 0.0:
            score += 4.0
        elif rs_60 <= -12.0:
            score -= 8.0

    return round(max(15.0, min(95.0, score)))


def build_stock_analysis(
    symbol: str,
    stock_snapshot: Dict[str, Any],
    technical_summary: Dict[str, Any],
    support_zones: List[Dict[str, Any]],
    resistance_zones: List[Dict[str, Any]],
    fundamentals: Optional[Dict[str, Any]] = None,
    nse_info: Optional[Dict[str, Any]] = None,
    sector_snapshot: Optional[Dict[str, Any]] = None,
    institutional_summary: Optional[Dict[str, Any]] = None,
    participant_oi_summary: Optional[Dict[str, Any]] = None,
    symbol_deals: Optional[Dict[str, Any]] = None,
    peers: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Assemble full Goldman-grade StockAnalysisData payload matching shared API contract."""
    sym = symbol.strip().upper()
    sector = str(stock_snapshot.get("sector") or "OTHER").upper()
    sector_mode = detect_sector_mode(sector)
    is_bank = sector_mode == "BANK_FINANCIALS"

    fund = fundamentals or {}
    nse = nse_info or {}
    tech = technical_summary or {}
    inst = institutional_summary or {}

    price = float(stock_snapshot.get("price") or 0.0)
    mfm = float(stock_snapshot.get("mfm") or 0.0)
    est_flow_cr = float(stock_snapshot.get("est_flow_cr") or 0.0)
    w52_high = float(stock_snapshot.get("w52_high") or price)
    w52_low = float(stock_snapshot.get("w52_low") or price)

    # Blend Yahoo & NSE fields (prefer Yahoo for multi-module stats, fallback to NSE)
    trailing_pe = fund.get("trailing_pe") if fund.get("trailing_pe") is not None else nse.get("symbol_pe")
    forward_pe = fund.get("forward_pe")
    peg_ratio = fund.get("peg_ratio")
    price_to_book = fund.get("price_to_book")
    ev_to_ebitda = fund.get("ev_to_ebitda")
    fcf_yield = fund.get("fcf_yield_pct")
    div_yield = fund.get("dividend_yield_pct")
    payout_ratio = fund.get("payout_ratio_pct")
    beta = fund.get("beta")
    days_to_earn = fund.get("days_to_earnings")
    next_earn_date = fund.get("next_earnings_date")

    roe = fund.get("roe_pct")
    roa = fund.get("roa_pct")
    roce = fund.get("roce_pct")
    opm = fund.get("opm_pct")
    opm_delta_bps = fund.get("opm_delta_bps")
    ebitda_margin = fund.get("ebitda_margin_pct")
    cfo_to_pat = fund.get("cfo_to_pat")
    cfo_to_pat_3y = fund.get("cfo_to_pat_3y")
    rev_growth = fund.get("rev_growth_pct")
    rev_cagr_3y = fund.get("rev_cagr_3y_pct")
    fwd_eps_growth = fund.get("fwd_eps_growth_pct")
    eps_cagr_3y = fund.get("eps_cagr_3y_pct")
    eps_rev_90d = fund.get("eps_revision_90d_pct")
    eps_surprise = fund.get("latest_eps_surprise_pct")
    net_debt_ebitda = fund.get("net_debt_to_ebitda")
    icr = fund.get("icr")
    share_cagr = fund.get("share_count_cagr_pct")

    promoter_pct = nse.get("promoter_pct") if nse.get("promoter_pct") is not None else fund.get("insider_pct")
    pledge_pct = nse.get("pledge_pct")
    fii_pct = nse.get("fii_pct") if nse.get("fii_pct") is not None else fund.get("fii_pct")
    dii_pct = nse.get("dii_pct") if nse.get("dii_pct") is not None else fund.get("dii_pct")
    inst_pct = fund.get("institution_pct")
    delivery_pct = nse.get("delivery_pct")
    delivery_qty = nse.get("delivery_qty")
    traded_qty = nse.get("traded_qty")
    gov_alerts = nse.get("governance_alerts") or []
    corporate_announcements = nse.get("corporate_announcements") or []
    shareholding_history = nse.get("shareholding_history") or []
    if not shareholding_history and any(x is not None for x in (promoter_pct, fii_pct, dii_pct)):
        latest_sh: Dict[str, Any] = {"period": "Latest"}
        if promoter_pct is not None:
            latest_sh["promoter_pct"] = round(float(promoter_pct), 2)
        if fii_pct is not None:
            latest_sh["fii_pct"] = round(float(fii_pct), 2)
        if dii_pct is not None:
            latest_sh["dii_pct"] = round(float(dii_pct), 2)
        if pledge_pct is not None:
            latest_sh["pledge_pct"] = round(float(pledge_pct), 2)
        shareholding_history = [latest_sh]
    quarterly_results = nse.get("quarterly_results") or []
    annual_financials = fund.get("annual_financials") or []

    # Fair Value & Valuation Football Field
    fair_value = fund.get("target_mean_price")
    bear_value = fund.get("target_low_price")
    bull_value = fund.get("target_high_price")

    # Justified P/B estimate for Banks/Financials if consensus target is absent
    if is_bank and fair_value is None and price > 0 and price_to_book and roe is not None:
        ke = 12.0
        g = 8.0
        justified_pb = max(0.7, min(4.5, (roe - g) / (ke - g)))
        fair_value = round(price * (justified_pb / price_to_book), 2)
        bear_value = round(fair_value * 0.84, 2)
        bull_value = round(fair_value * 1.18, 2)
    elif fair_value is not None and price > 0:
        if bear_value is None:
            bear_value = round(fair_value * 0.85, 2)
        if bull_value is None:
            bull_value = round(fair_value * 1.15, 2)

    upside_pct = round(((fair_value - price) / price) * 100.0, 2) if (fair_value and price > 0) else None
    mos_pct = upside_pct

    # --- Evaluate Fundamental Rows ---
    pe_for_eval = forward_pe if forward_pe is not None else trailing_pe
    sector_pe = nse.get("sector_pe")
    pe_bench = f"Sector {sector_pe:.1f}x" if sector_pe else "<= 25x (GARP)"
    pe_sig = _eval_threshold(
        pe_for_eval,
        pe_for_eval is not None and pe_for_eval <= (sector_pe if sector_pe else 25.0),
        pe_for_eval is not None and pe_for_eval <= (sector_pe * 1.15 if sector_pe else 32.0),
    )

    peg_sig = _eval_threshold(
        peg_ratio,
        peg_ratio is not None and 0.4 <= peg_ratio <= 1.2,
        peg_ratio is not None and 1.2 < peg_ratio <= 1.8,
    )

    justified_pb_est = round(max(0.7, min(4.5, (roe - 8.0) / 4.0)), 2) if (is_bank and roe is not None) else None
    pb_sig = _eval_threshold(
        price_to_book,
        price_to_book is not None and (
            price_to_book <= (justified_pb_est * 0.95 if justified_pb_est else 2.4)
        ),
        price_to_book is not None and (
            price_to_book <= (justified_pb_est * 1.15 if justified_pb_est else 3.2)
        ),
    )

    ev_sig = (
        "NEUTRAL"
        if is_bank
        else _eval_threshold(
            ev_to_ebitda,
            ev_to_ebitda is not None and ev_to_ebitda <= 11.0,
            ev_to_ebitda is not None and ev_to_ebitda <= 16.0,
        )
    )
    fcf_sig = (
        "NEUTRAL"
        if is_bank
        else _eval_threshold(
            fcf_yield,
            fcf_yield is not None and fcf_yield >= 3.5,
            fcf_yield is not None and fcf_yield >= 1.5,
        )
    )
    fv_sig = _eval_threshold(
        upside_pct,
        upside_pct is not None and upside_pct >= 15.0,
        upside_pct is not None and upside_pct >= 5.0,
    )

    if is_bank:
        valuation_rows = [
            _row("pb", "P/B vs Justified P/B", _fmt_num(price_to_book, "x"), f"Justified {justified_pb_est:.2f}x" if justified_pb_est else "<= 2.4x (Pvt) / 1.2x (PSU)", pb_sig, "FETCH"),
            _row("pe", "Forward / Trailing P/E", _pair_str(_fmt_num(forward_pe, "x"), _fmt_num(trailing_pe, "x")), pe_bench, pe_sig, "FETCH"),
            _row("roe_roa", "ROE / ROA Anchor", _pair_str(_fmt_num(roe, "%"), _fmt_num(roa, "%")), "ROE >= 15% · ROA >= 1.6%", _eval_threshold(roa if roa is not None else roe, (roa or 0) >= 1.6 and (roe or 0) >= 15.0, (roa or 0) >= 1.1 or (roe or 0) >= 12.0), "FETCH"),
            _row("div_yield", "Dividend Yield", _fmt_num(div_yield, "%"), ">= 1.0%", _eval_threshold(div_yield, (div_yield or 0) >= 1.5, (div_yield or 0) >= 0.5), "FETCH"),
            _row("fair_value", "Fair Value & MoS", f"{_fmt_inr(fair_value)} ({_fmt_num(upside_pct, '%', 1, signed=True)})" if fair_value else "—", ">= +15% Upside", fv_sig, "FETCH"),
            _row("ev_ebitda", "EV / EBITDA", "N/A (Lender Mode)", "Use P/B & ROE", "NEUTRAL", "FILING"),
            _row("fcf_yield", "FCF Yield", "N/A (Lender Mode)", "Use ROA & CRAR", "NEUTRAL", "FILING"),
        ]
    else:
        valuation_rows = [
            _row("pe", "Forward / Trailing P/E", _pair_str(_fmt_num(forward_pe, "x"), _fmt_num(trailing_pe, "x")), pe_bench, pe_sig, "FETCH"),
            _row("peg", "PEG Ratio", _fmt_num(peg_ratio, "x"), "0.5x – 1.2x (GARP)", peg_sig, "FETCH"),
            _row("ev_ebitda", "EV / EBITDA", _fmt_num(ev_to_ebitda, "x"), "<= 11x (Cyc <= 6x)", ev_sig, "FETCH"),
            _row("fcf_yield", "FCF Yield / Div Yield", _pair_str(_fmt_num(fcf_yield, "%"), _fmt_num(div_yield, "%")), "FCF >= 3.5%", fcf_sig, "FETCH"),
            _row("fair_value", "Fair Value & MoS", f"{_fmt_inr(fair_value)} ({_fmt_num(upside_pct, '%', 1, signed=True)})" if fair_value else "—", ">= +15% Upside", fv_sig, "FETCH"),
        ]

    # Growth & Quality Tab
    roce_val = roe if is_bank else (roce if roce is not None else roe)
    roce_sig = (
        _eval_threshold(roa if is_bank else roce_val, (roa or 0) >= 1.6, (roa or 0) >= 1.1)
        if is_bank and roa is not None
        else _eval_threshold(roce_val, (roce_val or 0) >= 18.0, (roce_val or 0) >= 12.0)
    )
    opm_sig = _eval_threshold(
        opm_delta_bps,
        opm_delta_bps is not None and opm_delta_bps >= -50.0,
        opm_delta_bps is not None and opm_delta_bps >= -150.0,
    )
    cfo_sig = (
        "NEUTRAL"
        if is_bank
        else _eval_threshold(
            cfo_to_pat,
            cfo_to_pat is not None and cfo_to_pat >= 0.85,
            cfo_to_pat is not None and cfo_to_pat >= 0.65,
        )
    )
    rev_sig = _eval_threshold(rev_growth, (rev_growth or 0) >= 10.0, (rev_growth or 0) >= 5.0)
    eps_sig = _eval_threshold(fwd_eps_growth, (fwd_eps_growth or 0) >= 14.0, (fwd_eps_growth or 0) >= 8.0)
    rev90_sig = _eval_threshold(
        eps_rev_90d,
        eps_rev_90d is not None and eps_rev_90d >= 2.0,
        eps_rev_90d is not None and eps_rev_90d > -5.0,
    )

    growth_quality_rows = [
        _row(
            "roce_roe",
            "ROA / ROE (Lender)" if is_bank else "ROCE / ROE",
            _pair_str(_fmt_num(roa, "%"), _fmt_num(roe, "%")) if is_bank else _pair_str(_fmt_num(roce, "%"), _fmt_num(roe, "%")),
            "ROA>=1.6%, ROE>=15%" if is_bank else "ROCE >= 18%",
            roce_sig,
            "FETCH",
        ),
        _row(
            "opm",
            "OPM / EBITDA % (3Y Δ)" if not is_bank else "Operating Margin / NIM",
            f"{_fmt_num(opm, '%')} ({_fmt_num(opm_delta_bps, ' bps', 0, signed=True)})" if opm is not None else "—",
            ">= -50 bps vs 3Y avg",
            opm_sig,
            "FETCH",
        ),
        _row(
            "cfo_pat",
            "Cash Conversion (CFO/PAT)",
            "N/A (Lender)" if is_bank else _pair_str(_fmt_num(cfo_to_pat, "x"), f"(3Y {_fmt_num(cfo_to_pat_3y, 'x')})" if cfo_to_pat_3y is not None else "—", sep=" "),
            ">= 0.85x",
            cfo_sig,
            "FETCH",
        ),
        _row("rev_growth", "Revenue Growth (YoY / 3Y)", _pair_str(_fmt_num(rev_growth, "%"), _fmt_num(rev_cagr_3y, "%")), ">= 10% YoY", rev_sig, "FETCH"),
        _row("eps_growth", "EPS Growth (Fwd / 3Y)", _pair_str(_fmt_num(fwd_eps_growth, "%"), _fmt_num(eps_cagr_3y, "%")), ">= 14% Fwd", eps_sig, "FETCH"),
        _row(
            "eps_rev",
            "90D EPS Rev / Qtr Surprise",
            _pair_str(_fmt_num(eps_rev_90d, "%", 1, signed=True), _fmt_num(eps_surprise, "%", 1, signed=True)),
            "Rev >= +2% (Block < -5%)",
            rev90_sig,
            "FETCH",
        ),
    ]

    # Balance Sheet, Capital Allocation & Ownership Tab
    debt_sig = (
        "NEUTRAL"
        if is_bank
        else _eval_threshold(
            net_debt_ebitda,
            net_debt_ebitda is not None and net_debt_ebitda <= 1.5 and (icr is None or icr >= 4.0),
            net_debt_ebitda is not None and net_debt_ebitda <= 2.5 and (icr is None or icr >= 2.5),
        )
    )
    payout_sig = _eval_threshold(
        payout_ratio,
        payout_ratio is not None and 20.0 <= payout_ratio <= 75.0,
        payout_ratio is not None and payout_ratio < 95.0,
    )
    pledge_sig = _eval_threshold(
        pledge_pct,
        pledge_pct is not None and pledge_pct <= 5.0,
        pledge_pct is not None and pledge_pct <= 15.0,
    )
    inst_val = (
        _pair_str(_fmt_num(fii_pct, "%"), _fmt_num(dii_pct, "%"), sep=" · ", left_label="FII ", right_label="DII ")
        if (fii_pct is not None or dii_pct is not None)
        else (f"Inst {_fmt_num(inst_pct, '%')}" if inst_pct is not None else "—")
    )
    balance_sheet_rows = [
        _row(
            "cash_equivalents",
            "Cash & Equivalents",
            # One cash number for the whole app (see METHODOLOGY.md): the
            # dated annual balance-sheet figure when available, else Yahoo's
            # current totalCash. The source/as-of is shown so it is never
            # confused with a cash-flow-statement closing balance.
            (
                f"₹{fund.get('cash_cr'):,.0f} Cr"
                + (f" · as of {fund.get('cash_as_of')}" if fund.get("cash_as_of") else "")
                if fund.get("cash_cr") is not None
                else "—"
            ),
            "Positive, covers ST debt",
            "NEUTRAL",
            "FETCH",
            note=(
                f"Source: {fund.get('cash_source')}. Cash-flow-statement closing "
                "cash can differ — it is a different statement/period, not a second cash balance."
                if fund.get("cash_source")
                else None
            ),
        ),
        _row(
            "solvency",
            "Asset Quality (GNPA/CRAR)" if is_bank else "Net Debt/EBITDA & ICR",
            "RBI Filing Needed" if is_bank else _pair_str(_fmt_num(net_debt_ebitda, "x"), _fmt_num(icr, "x"), sep=" · ", right_label="ICR "),
            "NNPA<=0.8%, CRAR>=15%" if is_bank else "<= 1.5x · ICR >= 4x",
            debt_sig,
            "FILING" if is_bank else "FETCH",
        ),
        _row(
            "cap_alloc",
            "Payout Ratio & Dilution",
            _pair_str(_fmt_num(payout_ratio, "%"), _fmt_num(share_cagr, "%", 1, signed=True), sep=" · ", right_label="Sh CAGR "),
            "Payout 25–70%, Dil <5%",
            payout_sig,
            "FETCH",
        ),
        _row(
            "promoter",
            "Promoter & Pledge %",
            _pair_str(_fmt_num(promoter_pct, "%"), _fmt_num(pledge_pct, "%"), sep=" · ", left_label="Prom ", right_label="Pledge "),
            "Pledge 0–5% (Sell >20%)",
            pledge_sig,
            "FILING" if pledge_pct is not None else "FETCH",
        ),
        _row(
            "institutional_own",
            "Institutional Ownership",
            inst_val,
            "Steady/Rising FII+MF",
            "HOLD" if (inst_pct or 0) >= 20.0 else "NEUTRAL",
            "FETCH",
        ),
    ]

    # Technical & Flow Tab
    dist_200 = tech.get("dist_200_pct")
    rs_60 = tech.get("rs_60d")
    rs_20 = tech.get("rs_20d")
    rsi14 = tech.get("rsi14")
    rsi_div = tech.get("rsi_divergence") or "NONE"
    rvol = tech.get("rvol")
    cmf20 = tech.get("cmf20")
    ma_align = tech.get("ma_alignment") or "MIXED"
    cross_state = tech.get("cross_state") or "NEUTRAL"
    ma_spread = tech.get("ma_spread_pct")
    slope_200 = tech.get("slope_200_pct")
    dd_52w = tech.get("drawdown_52w_pct")
    range_pos = tech.get("range_pos_52w_pct")
    atr14 = tech.get("atr14")
    atr_pct = tech.get("atr_pct")
    rr = tech.get("risk_reward")

    sector_flow = sector_snapshot.get("net_flow_cr") if sector_snapshot else None
    sector_dir = sector_snapshot.get("direction") if sector_snapshot else None
    fii_fut_long_pct = participant_oi_summary.get("fii_fut_long_pct") if participant_oi_summary else None
    inst_totals = inst.get("totals") or {}
    fii_net_tot = inst_totals.get("fii_net")
    dii_net_tot = inst_totals.get("dii_net")

    inst_bulk = [
        norm
        for d in (inst.get("bulk_deals") or [])
        if str(d.get("symbol", "")).upper() == sym
        for norm in [normalize_deal_record(d, kind="BULK", symbol=sym, source=str(d.get("source") or "NSE_LIVE"))]
        if norm
    ]
    inst_block = [
        norm
        for d in (inst.get("block_deals") or [])
        if str(d.get("symbol", "")).upper() == sym
        for norm in [normalize_deal_record(d, kind="BLOCK", symbol=sym, source=str(d.get("source") or "NSE_LIVE"))]
        if norm
    ]
    sd = symbol_deals or {}
    bulk_deals = mark_transfer_pairs(dedupe_deals([*inst_bulk, *(sd.get("bulk_deals") or [])]))
    block_deals = mark_transfer_pairs(dedupe_deals([*inst_block, *(sd.get("block_deals") or [])]))
    insider_deals = dedupe_deals(sd.get("insider_deals") or [])
    sast_deals = dedupe_deals(sd.get("sast_deals") or [])

    all_symbol_deals = bulk_deals + block_deals + insider_deals + sast_deals
    # Matched inter-fund transfer pairs are not net flow: exclude them from
    # the buy/sell sums (they would otherwise inflate both sides equally).
    flow_deals = [d for d in all_symbol_deals if not d.get("is_transfer")]
    transfer_deals = [d for d in all_symbol_deals if d.get("is_transfer")]
    net_buy_cr = round(sum(float(d.get("value_cr") or 0.0) for d in flow_deals if str(d.get("side") or "").upper() == "BUY"), 2)
    net_sell_cr = round(sum(float(d.get("value_cr") or 0.0) for d in flow_deals if str(d.get("side") or "").upper() == "SELL"), 2)
    net_value_cr = round(net_buy_cr - net_sell_cr, 2)
    transfer_value_cr = round(sum(float(d.get("value_cr") or 0.0) for d in transfer_deals), 2)
    insider_buy_qty = sum(int(d.get("quantity") or 0) for d in insider_deals + sast_deals if str(d.get("side") or "").upper() == "BUY")
    insider_sell_qty = sum(int(d.get("quantity") or 0) for d in insider_deals + sast_deals if str(d.get("side") or "").upper() == "SELL")
    promoter_activity = (
        "NET_ACCUMULATION"
        if insider_buy_qty > insider_sell_qty
        else "NET_DISPOSAL"
        if insider_sell_qty > insider_buy_qty
        else "NONE"
    )
    dates = [str(d.get("date") or "") for d in all_symbol_deals if d.get("date")]
    deals_summary = {
        "total_count": len(all_symbol_deals),
        "bulk_count": len(bulk_deals),
        "block_count": len(block_deals),
        "insider_count": len(insider_deals),
        "sast_count": len(sast_deals),
        "net_buy_cr": net_buy_cr,
        "net_sell_cr": net_sell_cr,
        "net_value_cr": net_value_cr,
        "transfer_count": len(transfer_deals),
        "transfer_value_cr": transfer_value_cr,
        "latest_deal_date": max(dates) if dates else None,
        "promoter_activity": promoter_activity,
    }

    flow_technical_rows = [
        _row(
            "ma_regime",
            "MA Stack & Cross",
            f"{ma_align} · {cross_state} ({_fmt_num(ma_spread, '%', 1, signed=True)})",
            "Bullish Stack / Golden X",
            "INVEST" if ma_align == "BULLISH_STACK" else ("SELL" if ma_align == "BEARISH_STACK" else "HOLD"),
            "DERIVED",
        ),
        _row(
            "dist_200",
            "Dist from 200-DMA & Slope",
            f"{_fmt_num(dist_200, '%', 1, signed=True)} (Slope {_fmt_num(slope_200, '%', 2, signed=True)})",
            "+1% to +12% (Avg ±3%)",
            _eval_threshold(dist_200, dist_200 is not None and 0.0 <= dist_200 <= 15.0, dist_200 is not None and -5.0 <= dist_200 <= 25.0),
            "DERIVED",
        ),
        _row(
            "rs_nifty",
            "Rel Strength vs Nifty 50",
            f"60D {_fmt_num(rs_60, 'pp', 1, signed=True)} · 20D {_fmt_num(rs_20, 'pp', 1, signed=True)}",
            "60D > +2pp",
            _eval_threshold(rs_60, rs_60 is not None and rs_60 > 2.0, rs_60 is not None and rs_60 >= -4.0),
            "DERIVED",
        ),
        _row(
            "rsi_mom",
            "RSI(14) & Divergence",
            f"{_fmt_num(rsi14, '', 1)} ({rsi_div})",
            "50–68 Bull / 30–40 Avg",
            _eval_threshold(rsi14, rsi14 is not None and 50.0 <= rsi14 <= 68.0, rsi14 is not None and 32.0 <= rsi14 <= 75.0),
            "DERIVED",
        ),
        _row(
            "rvol_deliv",
            "RVOL & Cash Delivery %",
            f"{_fmt_num(rvol, 'x')} · Deliv {_fmt_num(delivery_pct, '%', 1)}",
            "RVOL >= 1.2x · Deliv >= 50%",
            _eval_threshold(delivery_pct if delivery_pct is not None else rvol, (delivery_pct or 0) >= 50.0 or (rvol or 0) >= 1.3, (delivery_pct or 35.0) >= 35.0),
            "FETCH" if delivery_pct is not None else "DERIVED",
        ),
        _row(
            "money_flow",
            "MFM, Flow & CMF(20)",
            f"MFM {mfm:+.2f} · ₹{est_flow_cr:+.1f}Cr · CMF {_fmt_num(cmf20, '', 2, signed=True)}",
            "CMF >= +0.08 · MFM >= +0.25",
            _eval_threshold(cmf20, cmf20 is not None and cmf20 >= 0.08, cmf20 is not None and cmf20 >= -0.05),
            "LIVE",
        ),
        _row(
            "sector_inst",
            "Sector & Macro FII/DII",
            f"Sec {sector_dir or '—'} ({_fmt_num(sector_flow, 'Cr', 1, signed=True)}) · FII Fut {_fmt_num(fii_fut_long_pct, '%', 1)}",
            "Sector INFLOW · FII Fut >45%",
            "INVEST" if (sector_flow or 0) > 0 and (fii_fut_long_pct or 50) >= 45 else ("SELL" if (sector_flow or 0) < 0 and (fii_fut_long_pct or 50) < 30 else "HOLD"),
            "LIVE",
            note=f"90d Cash Net: FII ₹{fii_net_tot or 0:+,.0f}Cr / DII ₹{dii_net_tot or 0:+,.0f}Cr" if inst_totals else None,
        ),
        _row(
            "deals_activity",
            "Bulk/Block & Insider Deals",
            f"{deals_summary['total_count']} deal(s) · Net ₹{net_value_cr:+.1f}Cr" if deals_summary["total_count"] > 0 else "0 recent deals",
            "Net Buy / Promoter Accumulation",
            "INVEST" if (net_value_cr > 0 or promoter_activity == "NET_ACCUMULATION") else ("SELL" if (net_value_cr < 0 or promoter_activity == "NET_DISPOSAL") else "NEUTRAL"),
            "FILING" if (insider_deals or sast_deals) else "FETCH",
            note=f"Bulk {len(bulk_deals)} · Block {len(block_deals)} · PIT {len(insider_deals)} · SAST {len(sast_deals)}",
        ),
    ]

    # Red Flags & Catalysts Tab
    red_flags: List[Dict[str, Any]] = []
    for alert in gov_alerts:
        red_flags.append(_row(
            f"gov_{alert.get('keyword', 'alert')}",
            f"Governance Alert ({alert.get('date', 'Recent')})",
            alert.get("subject", "Regulatory / Auditor filing"),
            "Zero Severe Filings",
            "SELL",
            "FILING",
        ))
    if pledge_pct is not None and pledge_pct > 20.0:
        red_flags.append(_row("pledge_high", "High Promoter Pledge", f"{pledge_pct:.1f}%", "< 10% Safe", "SELL", "FILING"))
    if not is_bank and cfo_to_pat_3y is not None and cfo_to_pat_3y < 0.50:
        red_flags.append(_row("cfo_weak", "Weak 3Y Cash Conversion", f"{cfo_to_pat_3y:.2f}x", ">= 0.85x", "SELL", "FETCH"))
    if not is_bank and net_debt_ebitda is not None and net_debt_ebitda > 4.0 and (icr is not None and icr < 2.0):
        red_flags.append(_row("leverage_stress", "Elevated Leverage Stress", f"{net_debt_ebitda:.2f}x (ICR {_fmt_num(icr, 'x')})", "<= 2.5x", "SELL", "FETCH"))

    red_flag_count = len(red_flags)
    risk_rows = list(red_flags)
    if eps_rev_90d is not None and eps_rev_90d <= -5.0:
        risk_rows.append(_row("eps_cut", "Near-Term 90D EPS Revision", f"{eps_rev_90d:+.1f}%", "> -5% for Avg", "HOLD", "FETCH"))
    risk_rows.extend([
        _row(
            "beta_vol",
            "Beta & ATR(14) Volatility",
            f"Beta {_fmt_num(beta, '', 2)} · ATR {_fmt_inr(atr14)} ({_fmt_num(atr_pct, '%', 2)})",
            "Beta 0.7–1.2 · Normal Vol",
            _eval_threshold(beta, beta is not None and beta <= 1.2, beta is not None and beta <= 1.5),
            "FETCH" if beta is not None else "DERIVED",
        ),
        _row(
            "drawdown_52w",
            "52W Drawdown & Position",
            f"{_fmt_num(dd_52w, '%', 1)} from High (Pos {_fmt_num(range_pos, '%', 0)})",
            "Orderly > -20%",
            _eval_threshold(dd_52w, dd_52w is not None and dd_52w >= -12.0, dd_52w is not None and dd_52w >= -25.0),
            "LIVE",
        ),
        _row(
            "earnings_event",
            "Next Earnings Catalyst",
            f"{next_earn_date} ({days_to_earn}d)" if next_earn_date else "—",
            "Event Sizing Check",
            "HOLD" if (days_to_earn is not None and 0 <= days_to_earn <= 7) else "NEUTRAL",
            "FETCH",
        ),
        _row(
            "gov_status",
            "Governance & Regulatory Scan",
            "CLEAR (0 Flags)" if red_flag_count == 0 else f"{red_flag_count} Active Flag(s)",
            "0 Severe Flags",
            "INVEST" if red_flag_count == 0 else "SELL",
            "FILING",
        ),
    ])

    # --- Composite Scores ---
    fund_pairs = [
        (pe_sig, 7.0),
        (pb_sig if is_bank else peg_sig, 6.0),
        (ev_sig if not is_bank else None, 5.0),
        (fv_sig, 7.0),
        (roce_sig, 10.0),
        (opm_sig, 8.0),
        (cfo_sig if not is_bank else None, 7.0),
        (rev_sig, 6.0),
        (eps_sig, 8.0),
        (rev90_sig, 6.0),
        (debt_sig if not is_bank else None, 6.0),
        (payout_sig, 4.0),
        (pledge_sig, 5.0),
    ]
    fund_score, fund_cov = _weighted_avg(fund_pairs)
    tech_score = _compute_technical_score(
        stock=stock_snapshot,
        tech=tech,
        support_zones=support_zones,
        sector_flow_cr=sector_flow,
        fii_fut_long_pct=fii_fut_long_pct,
        stock_bulk_deals=bulk_deals,
        stock_block_deals=block_deals,
        delivery_pct=delivery_pct,
        stock_insider_deals=insider_deals,
        stock_sast_deals=sast_deals,
    )
    lt_tech_score = _compute_lt_tech_score(
        stock=stock_snapshot,
        tech=tech,
        support_zones=support_zones,
        delivery_pct=delivery_pct,
    )
    severe_collapse = (
        dist_200 is not None
        and dist_200 <= -20.0
        and slope_200 is not None
        and slope_200 < -1.0
        and rs_60 is not None
        and rs_60 <= -12.0
        and cmf20 is not None
        and cmf20 <= -0.15
    )
    if fund_score is not None:
        potential_score = round(0.75 * fund_score + 0.25 * lt_tech_score)
    elif severe_collapse:
        potential_score = min(44, lt_tech_score)
    else:
        # Balanced 3-5Y baseline (50-70) when external fundamentals are unavailable
        clamped_lt = max(30.0, min(90.0, float(lt_tech_score)))
        potential_score = round(50.0 + (clamped_lt - 30.0) * (20.0 / 60.0))

    # --- Risk Rating (3-5Y Horizon) ---
    risk_rating = "LOW-MOD"
    if (
        red_flag_count > 0
        or (pledge_pct is not None and pledge_pct > 15.0)
        or (not is_bank and net_debt_ebitda is not None and net_debt_ebitda > 3.5)
        or (beta is not None and beta > 1.6)
        or (atr_pct is not None and atr_pct > 4.5)
    ):
        risk_rating = "HIGH"
    elif (beta is not None and beta > 1.25) or (atr_pct is not None and atr_pct > 3.2) or (dd_52w is not None and dd_52w < -22.0):
        risk_rating = "MODERATE"
    elif (beta is None or beta <= 0.95) and (atr_pct is None or atr_pct <= 2.2) and (dd_52w is None or dd_52w > -12.0):
        risk_rating = "LOW"

    # --- Support / Resistance / Stops ---
    s1 = support_zones[0] if len(support_zones) >= 1 else None
    s2 = support_zones[1] if len(support_zones) >= 2 else s1
    r1 = resistance_zones[0] if len(resistance_zones) >= 1 else None
    ma200 = tech.get("ma200")
    ma50 = tech.get("ma50")

    hard_stop: Optional[float] = None
    if s2 and atr14 is not None:
        hard_stop = round(max(0.01, float(s2["low"]) - 1.0 * float(atr14)), 2)
    elif s1 and atr14 is not None:
        hard_stop = round(max(0.01, float(s1["low"]) - 1.5 * float(atr14)), 2)
    elif price > 0 and atr14 is not None:
        hard_stop = round(max(0.01, price - 2.0 * float(atr14)), 2)

    regime_stop = round(float(ma200) * 0.80, 2) if ma200 else None
    trailing_trim = round(float(r1["high"]), 2) if r1 else (round(float(ma200) * 1.28, 2) if ma200 else None)

    # --- 4-Gate Averaging-Down Guardrail (3-5Y Horizon) ---
    # Gate 1: Fundamental Intactness
    g1_issues: List[str] = []
    if red_flag_count > 0:
        g1_issues.append(f"{red_flag_count} red flag(s)")
    if eps_rev_90d is not None and eps_rev_90d < -5.0:
        g1_issues.append(f"EPS rev {eps_rev_90d:+.1f}%")
    if pledge_pct is not None and pledge_pct > 10.0:
        g1_issues.append(f"Pledge {pledge_pct:.1f}%")
    if fund_score is not None and fund_score < 55:
        g1_issues.append(f"Fund {fund_score}/100 < 55")
    if fund_score is None and len(g1_issues) == 0:
        g1_passed = True
        g1_detail = "0 red flags · verify filings (provisional)"
    else:
        g1_passed = len(g1_issues) == 0
        g1_detail = (
            f"Intact (Fund {fund_score}/100, 0 red flags)"
            if g1_passed
            else f"Blocked: {', '.join(g1_issues)}"
        )

    # Gate 2: Structural Support / Value Dip Gate
    at_s1_s2 = any(
        float(z["low"]) <= price <= float(z["high"]) * 1.015
        for z in support_zones[:2]
    )
    in_200d_value_zone = dist_200 is not None and dist_200 <= 4.0
    in_52w_dip_zone = dd_52w is not None and dd_52w <= -10.0
    g2_passed = bool(at_s1_s2 or in_200d_value_zone or in_52w_dip_zone)
    if at_s1_s2 and s1:
        g2_detail = f"Inside support {s1['label']} (₹{s1['low']:,.0f}–₹{s1['high']:,.0f})"
    elif in_200d_value_zone:
        g2_detail = f"Value dip vs 200-DMA ({dist_200:+.1f}%)"
    elif in_52w_dip_zone:
        g2_detail = f"52W pullback accumulation ({dd_52w:.1f}%)"
    elif s1:
        g2_detail = f"Extended; wait for S1 ₹{s1['low']:,.0f}–₹{s1['high']:,.0f}"
    else:
        g2_detail = "No active dip/support test"

    # Gate 3: Anti-Falling-Knife Gate (3-5Y panic capitulation guard)
    heavy_dist = (rvol is not None and rvol >= 1.8 and cmf20 is not None and cmf20 <= -0.15)
    knife_reasons: List[str] = []
    if dd_52w is not None and dd_52w <= -35.0:
        knife_reasons.append(f"DD {dd_52w:.1f}%")
    if dist_200 is not None and dist_200 <= -18.0:
        knife_reasons.append(f"200D {dist_200:+.1f}%")
    if heavy_dist:
        knife_reasons.append("Panic CMF distribution")
    if mfm < -0.25 and (rsi14 is not None and rsi14 < 25.0):
        knife_reasons.append("Capitulation RSI<25")
    g3_passed = len(knife_reasons) == 0
    g3_detail = (
        f"Stabilized (DD {_fmt_num(dd_52w, '%', 1)}, MFM {mfm:+.2f})"
        if g3_passed
        else f"Panic risk: {', '.join(knife_reasons)}"
    )

    # Gate 4: Tranche & Spacing Discipline (30/35/35% long-term tranches)
    min_step = round(max((atr14 or 0.0) * 1.5, price * 0.04), 2) if price > 0 else 0.0
    g4_passed = bool(price > 0 and (dist_200 is None or dist_200 <= 12.0))
    g4_detail = (
        f"Step >= ₹{min_step:,.0f} (max(1.5xATR, 4%)); 30/35/35% tranches"
        if g4_passed
        else "Extended >12% above 200-DMA; do not average up"
    )

    gates = [
        {"id": "fundamental_intact", "label": "Fundamental Intactness", "passed": g1_passed, "detail": g1_detail},
        {"id": "structural_support", "label": "Value Dip / Support (S1/200D)", "passed": g2_passed, "detail": g2_detail},
        {"id": "anti_falling_knife", "label": "Anti-Falling-Knife", "passed": g3_passed, "detail": g3_detail},
        {"id": "tranche_spacing", "label": "Tranche & Spacing Discipline", "passed": g4_passed, "detail": g4_detail},
    ]
    passed_count = sum(1 for g in gates if g["passed"])
    avg_eligible = passed_count == 4

    # --- Final Verdict & Override Determination (3-5Y Horizon) ---
    hard_sell_reasons: List[str] = []
    if gov_alerts:
        hard_sell_reasons.append(f"Governance Alert: {gov_alerts[0].get('keyword', 'filing').upper()}")
    if pledge_pct is not None and pledge_pct > 20.0:
        hard_sell_reasons.append(f"Promoter Pledge {pledge_pct:.1f}% > 20%")
    if not is_bank and cfo_to_pat_3y is not None and cfo_to_pat_3y < 0.50:
        hard_sell_reasons.append(f"3Y CFO/PAT {cfo_to_pat_3y:.2f}x < 0.50x")
    if not is_bank and net_debt_ebitda is not None and net_debt_ebitda > 4.0 and icr is not None and icr < 2.0:
        hard_sell_reasons.append(f"Leverage {net_debt_ebitda:.1f}x w/ ICR {icr:.1f}x")
    if severe_collapse:
        hard_sell_reasons.append(f"3–5Y Structural Collapse ({dist_200:+.1f}% vs 200D, RS {rs_60:+.1f}pp)")

    extreme_overval = bool(
        upside_pct is not None
        and upside_pct <= -15.0
        and ((peg_ratio is not None and peg_ratio > 2.8) or (fwd_eps_growth is not None and fwd_eps_growth < 5.0))
    )
    override_alert = f"OVERRIDE: {' · '.join(hard_sell_reasons)}" if hard_sell_reasons else None

    is_sell = bool(
        hard_sell_reasons
        or (fund_score is not None and fund_score < 42)
        or extreme_overval
    )
    not_panic = bool((rsi14 is None or rsi14 >= 28.0) or mfm >= -0.2)
    is_invest = bool(
        not is_sell
        and not_panic
        and (
            potential_score >= 70
            or (potential_score >= 68 and (upside_pct is None or upside_pct >= 10.0))
            or (fund_score is not None and fund_score >= 68 and upside_pct is not None and upside_pct >= 10.0)
        )
    )

    if is_sell:
        verdict = "SELL / EXIT"
        verdict_subtitle = hard_sell_reasons[0] if hard_sell_reasons else "3–5Y fundamental thesis impairment"
    elif is_invest:
        verdict = "INVEST"
        verdict_subtitle = (
            f"3–5Y Buy · Outperform {potential_score}%"
            + (f" · Fund {fund_score}/100" if fund_score is not None else "")
        )
    elif avg_eligible:
        verdict = "HOLD & AVERAGE"
        verdict_subtitle = "3–5Y Dip Accumulation · 4/4 Gates Pass"
    elif g1_passed and g3_passed and potential_score >= 52:
        verdict = "HOLD — WAIT FOR S1"
        verdict_subtitle = f"Thesis intact · Wait for {s1['label']} / dip" if s1 else "Thesis intact · Wait for value dip"
    else:
        verdict = "HOLD — DO NOT ADD"
        verdict_subtitle = "Avg blocked — await fundamental/stabilization check"

    # --- Crisp 2-line Goldman-Style Thesis ---
    fv_clause = (
        f"Fair value {_fmt_inr(fair_value)} ({upside_pct:+.1f}% upside)"
        if fair_value and upside_pct is not None
        else "external fundamental targets awaiting fetch"
    )
    tech_clause = (
        f"{ma_align.replace('_', ' ').title()} regime ({_fmt_num(dist_200, '%', 1, signed=True)} vs 200D), "
        f"RSI {_fmt_num(rsi14, '', 1)}, CMF {_fmt_num(cmf20, '', 2, signed=True)}"
    )
    if verdict == "SELL / EXIT":
        thesis = (
            f"Risk-off stance triggered ({verdict_subtitle}). "
            f"{tech_clause}; protect capital below hard stop {_fmt_inr(hard_stop)}."
        )
    elif verdict == "INVEST":
        thesis = (
            f"High-conviction setup with {fv_clause} and supportive institutional flow (₹{est_flow_cr:+.1f}Cr). "
            f"{tech_clause} with R:R {_fmt_num(rr, ':1', 1)}."
        )
    else:
        thesis = (
            f"{sector.title()} franchise ({sector_mode.replace('_', ' ').lower()}) with {fv_clause}. "
            f"{tech_clause}; averaging gates {passed_count}/4."
        )

    # --- Playbook ---
    entry_zone_str = (
        f"₹{s1['low']:,.0f}–₹{s1['high']:,.0f} ({s1['label']})"
        if s1
        else (f"Near 50D {_fmt_inr(tech.get('ma50'))}" if tech.get("ma50") else f"Near {_fmt_inr(price)}")
    )
    breakout_str = f"> ₹{r1['high']:,.0f} ({r1['label']}) w/ RVOL >= 1.5x" if r1 else "Breakout > 20D High w/ RVOL >= 1.5x"
    target_r1_val: Optional[float] = (
        round(float(r1["high"]), 2)
        if r1 and r1.get("high") is not None
        else (round(float(w52_high), 2) if w52_high > 0 else None)
    )
    target_fv_val: Optional[float] = round(float(fair_value), 2) if fair_value is not None else None
    rr_val: Optional[float] = round(float(rr), 2) if rr is not None else None

    # --- Position sizing (example at the default 1% risk budget) ---
    # Entry is the breakout trigger (R1 high); the stop is the ATR-based
    # hard stop. See position_size.py: position value (cash deployed) and
    # capital at risk (loss if stopped out) are different numbers and are
    # labelled as such — do not merge them.
    sizing_entry = target_r1_val if target_r1_val else (round(float(price), 2) if price > 0 else None)
    sizing_entry_label = "Breakout trigger (R1)" if target_r1_val else "Current price"
    position_size = (
        compute_position_size(DEFAULT_CAPITAL, DEFAULT_RISK_PCT, sizing_entry, hard_stop)
        if sizing_entry and hard_stop
        else None
    )

    playbook = {
        "entry_zone": entry_zone_str,
        "breakout_trigger": breakout_str,
        "target_r1": target_r1_val,
        "target_fair_value": target_fv_val,
        "risk_reward": rr_val,
        "tranche_plan": "30% Core → 35% @ S1 → 35% @ S2",
        "portfolio_cap": "Max 8–10% single-stock cap",
        "position_size": position_size,
        "position_size_entry_label": sizing_entry_label,
        "averaging": {
            "eligible": avg_eligible,
            "passed_count": passed_count,
            "total_count": 4,
            "status_label": f"ELIGIBLE ({passed_count}/4)" if avg_eligible else f"BLOCKED ({passed_count}/4)",
            "gates": gates,
        },
        "hard_stop": hard_stop,
        "hard_stop_rule": f"{s2['label']}.low - 1.0×ATR14" if s2 else "1.5×ATR14 below S1",
        "regime_stop": regime_stop,
        "regime_stop_rule": "3–5Y collapse: <= -20% vs 200D + neg slope + CMF <= -0.15",
        "trailing_trim_price": trailing_trim,
        "trailing_trim_rule": "Trim 25–50% if Dist 200D > +28% & RSI > 75; trail 2.5×ATR14",
    }

    levels = {
        "rvol": rvol,
        "delivery_pct": delivery_pct,
        "delivery_qty": delivery_qty,
        "traded_qty": traded_qty,
        "delivery_20d_pct": None,
        "atr14": atr14,
        "atr_pct": atr_pct,
        "rsi14": rsi14,
        "rsi_divergence": rsi_div,
        "cmf20": cmf20,
        "ma_alignment": ma_align,
        "cross_state": cross_state,
        "ma_spread_pct": ma_spread,
        "slope_200_pct": slope_200,
        "dist_200_pct": dist_200,
        "rs_60d": rs_60,
        "rs_20d": rs_20,
        "drawdown_52w_pct": dd_52w,
        "range_pos_52w_pct": range_pos,
    }

    # Build deterministic SWOT & Pillar score breakdown for visual overview
    strengths: List[str] = []
    weaknesses: List[str] = []
    opportunities: List[str] = []
    threats: List[str] = []

    if roe is not None and roe >= 15.0:
        strengths.append(f"Healthy return on equity ({roe:.1f}% ROE).")
    if not is_bank and roce is not None and roce >= 16.0:
        strengths.append(f"Strong capital efficiency ({roce:.1f}% ROCE).")
    if opm is not None and opm >= 16.0:
        strengths.append(f"Solid operating profitability ({opm:.1f}% OPM).")
    if not is_bank and cfo_to_pat_3y is not None and cfo_to_pat_3y >= 0.85:
        strengths.append(f"High cash conversion ({cfo_to_pat_3y:.2f}x 3Y CFO/PAT).")
    if ma_align == "BULLISH_STACK":
        strengths.append("Price, 20-DMA, 50-DMA & 200-DMA aligned in bullish stack.")
    if rs_60 is not None and rs_60 > 5.0:
        strengths.append(f"Outperforming Nifty 50 by +{rs_60:.1f}pp over 60 sessions.")

    if rev_growth is not None and rev_growth < 0:
        weaknesses.append(f"Recent revenue contraction ({rev_growth:+.1f}% YoY).")
    if opm_delta_bps is not None and opm_delta_bps < -150:
        weaknesses.append(f"Margin compression ({opm_delta_bps:+.0f} bps vs 3Y baseline).")
    if not is_bank and net_debt_ebitda is not None and net_debt_ebitda > 2.5:
        weaknesses.append(f"Elevated leverage ({net_debt_ebitda:.2f}x Net Debt/EBITDA).")
    if ma_align == "BEARISH_STACK":
        weaknesses.append("Downtrend structure (price trading below 50 & 200 DMA).")
    if dd_52w is not None and dd_52w < -25.0:
        weaknesses.append(f"Trading {abs(dd_52w):.1f}% below 52-week high.")

    if upside_pct is not None and upside_pct >= 12.0:
        opportunities.append(f"Implied {upside_pct:+.1f}% upside toward base fair value ({_fmt_inr(fair_value)}).")
    if fwd_eps_growth is not None and fwd_eps_growth >= 15.0:
        opportunities.append(f"Strong forward earnings growth outlook ({fwd_eps_growth:+.1f}%).")
    if deals_summary["promoter_activity"] == "NET_ACCUMULATION":
        opportunities.append("Recent insider / promoter buying activity detected in NSE filings.")
    if sector_flow is not None and sector_flow > 0:
        opportunities.append(f"Supportive sector money inflow ({sector} +₹{sector_flow:.1f} Cr).")

    if trailing_pe is not None and sector_pe and trailing_pe > sector_pe * 1.35:
        threats.append(f"Valuation premium ({trailing_pe:.1f}x P/E vs sector {sector_pe:.1f}x).")
    if pledge_pct is not None and pledge_pct > 10.0:
        threats.append(f"Promoter pledge overhang ({pledge_pct:.1f}%).")
    if red_flag_count > 0:
        threats.append(f"{red_flag_count} active governance/regulatory flag(s) in filings.")
    if beta is not None and beta > 1.3:
        threats.append(f"Above-market volatility (Beta {beta:.2f}).")
    if days_to_earn is not None and 0 <= days_to_earn <= 10:
        threats.append(f"Upcoming earnings event in {days_to_earn} day(s) ({next_earn_date}).")

    def _pillar_avg(rows: List[Dict[str, Any]]) -> Optional[int]:
        vals = [SIGNAL_SCORE[r["signal"]] for r in rows if r.get("signal") in SIGNAL_SCORE]
        return round(sum(vals) / len(vals)) if vals else None

    score_pillars = [
        {"key": "valuation", "label": "Valuation", "score": _pillar_avg(valuation_rows)},
        {"key": "growth_quality", "label": "Growth & Quality", "score": _pillar_avg(growth_quality_rows)},
        {"key": "balance_sheet", "label": "Balance Sheet", "score": _pillar_avg(balance_sheet_rows)},
        {"key": "flow_technicals", "label": "Flow & Technicals", "score": tech_score},
        {"key": "governance", "label": "Governance", "score": _pillar_avg(risk_rows)},
    ]

    return {
        "symbol": sym,
        "sector": sector,
        "sector_mode": sector_mode,
        "verdict": verdict,
        "verdict_subtitle": verdict_subtitle,
        "thesis": thesis,
        "override_alert": override_alert,
        "scores": {
            "potential": potential_score,
            "fundamental": fund_score,
            "technical": tech_score,
            "fundamental_coverage_pct": fund_cov,
        },
        "score_pillars": score_pillars,
        "valuation_summary": {
            "fair_value": fair_value,
            "bear_value": bear_value,
            "bull_value": bull_value,
            "upside_pct": upside_pct,
            "margin_of_safety_pct": mos_pct,
            "risk_rating": risk_rating,
            "beta": beta,
            "days_to_earnings": days_to_earn,
            "next_earnings_date": next_earn_date,
        },
        "playbook": playbook,
        "levels": levels,
        "tabs": {
            "valuation": valuation_rows,
            "growth_quality": growth_quality_rows,
            "balance_sheet": balance_sheet_rows,
            "flow_technicals": flow_technical_rows,
            "red_flags_catalysts": risk_rows,
        },
        "red_flag_count": red_flag_count,
        "bulk_deals": bulk_deals,
        "block_deals": block_deals,
        "insider_deals": insider_deals,
        "sast_deals": sast_deals,
        "deals_summary": deals_summary,
        "quarterly_results": quarterly_results,
        "annual_financials": annual_financials,
        "shareholding_history": shareholding_history,
        "corporate_announcements": corporate_announcements,
        "peers": peers or [],
        "swot": {
            "strengths": strengths or ["Steady large-cap constituent with active liquidity."],
            "weaknesses": weaknesses or ["No major fundamental or trend weakness flagged."],
            "opportunities": opportunities or ["Watch support zones and volume confirmation."],
            "threats": threats or ["Normal market and sector beta risks apply."],
        },
        "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
    }
