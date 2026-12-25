"""Async Yahoo Finance public chart fallback client for NSE indices & stocks."""

from __future__ import annotations

import asyncio
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote
import httpx

IST = timezone(timedelta(hours=5, minutes=30))
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=5d"
YAHOO_HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")
YAHOO_CRUMB_URL = "https://query1.finance.yahoo.com/v1/test/getcrumb"
YAHOO_SUMMARY_URL = "https://query1.finance.yahoo.com/v10/finance/quoteSummary/{ticker}"
YAHOO_SUMMARY_MODULES = (
    "summaryDetail,defaultKeyStatistics,financialData,earningsTrend,"
    "earningsHistory,majorHoldersBreakdown,calendarEvents"
)
YAHOO_TIMESERIES_TYPES = (
    "annualTotalRevenue,annualNetIncome,annualOperatingIncome,annualEBIT,annualEBITDA,"
    "annualInterestExpense,annualTotalAssets,annualCurrentLiabilities,annualTotalDebt,"
    "annualCashAndCashEquivalents,annualOperatingCashFlow,annualFreeCashFlow,"
    "annualCapitalExpenditure,annualOrdinarySharesNumber,annualShareIssued,"
    "annualStockholdersEquity,quarterlyPeRatio,quarterlyPbRatio,"
    "quarterlyEnterprisesValueEBITDARatio,trailingEnterprisesValueEBITDARatio"
)


def _raw_num(val: Any) -> Optional[float]:
    """Extract numeric float from Yahoo Finance `{raw, fmt}` dict or scalar."""
    if val is None:
        return None
    if isinstance(val, dict):
        val = val.get("raw")
    if isinstance(val, bool) or val is None:
        return None
    try:
        out = float(val)
        return out if out == out else None  # reject NaN
    except (TypeError, ValueError):
        return None


def _cagr(latest: Optional[float], earliest: Optional[float], periods: int) -> Optional[float]:
    if latest is None or earliest is None or periods <= 0 or earliest <= 0 or latest <= 0:
        return None
    return ((latest / earliest) ** (1.0 / periods) - 1.0) * 100.0


def _extract_prev_close_from_bars(result: Dict[str, Any], meta: Dict[str, Any]) -> Optional[float]:
    """Derive prior session close from 5d daily bars when meta previousClose is absent."""
    timestamps = result.get("timestamp") or []
    quotes = (result.get("indicators", {}).get("quote") or [{}])[0]
    closes = quotes.get("close") or []

    valid_bars = [
        (ts, float(cl))
        for ts, cl in zip(timestamps, closes)
        if ts is not None and cl is not None
    ]
    if not valid_bars:
        return None

    market_ts = meta.get("regularMarketTime")
    last_bar_date = datetime.fromtimestamp(valid_bars[-1][0], tz=IST).date()
    if market_ts is not None:
        market_date = datetime.fromtimestamp(market_ts, tz=IST).date()
        if last_bar_date < market_date:
            return valid_bars[-1][1]

    if len(valid_bars) >= 2:
        return valid_bars[-2][1]
    return valid_bars[-1][1]


class YahooFinanceClient:
    """Fetches NSE index and stock quotes from Yahoo Finance when NSE direct polling is blocked."""

    def __init__(self, concurrency: int = 20) -> None:
        self._client = httpx.AsyncClient(
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "application/json",
            },
            timeout=10.0,
            limits=httpx.Limits(
                max_connections=30,
                max_keepalive_connections=20,
                keepalive_expiry=30.0,
            ),
            follow_redirects=True,
        )
        self._sem = asyncio.Semaphore(concurrency)
        self._crumb: Optional[str] = None
        self._crumb_ts: float = 0.0
        self._crumb_lock = asyncio.Lock()

    async def _fetch_one(self, ticker_symbol: str, out_symbol: str) -> Optional[Dict[str, Any]]:
        ticker = quote(ticker_symbol, safe="")
        url = YAHOO_CHART_URL.format(ticker=ticker)
        async with self._sem:
            try:
                resp = await self._client.get(url)
                if resp.status_code != 200:
                    return None
                payload = resp.json()
                results = payload.get("chart", {}).get("result") or []
                if not results:
                    return None
                result = results[0]
                meta = result.get("meta") or {}
                price = meta.get("regularMarketPrice")
                if price is None:
                    return None
                price_f = float(price)

                bar_prev = _extract_prev_close_from_bars(result, meta)
                if ticker_symbol.startswith("^"):
                    raw_prev = (
                        meta.get("regularMarketPreviousClose")
                        or bar_prev
                        or meta.get("previousClose")
                    )
                else:
                    raw_prev = (
                        meta.get("regularMarketPreviousClose")
                        or meta.get("previousClose")
                        or bar_prev
                    )
                prev_close = float(raw_prev) if raw_prev is not None else price_f

                day_low = float(meta.get("regularMarketDayLow") or price_f)
                day_high = float(meta.get("regularMarketDayHigh") or price_f)
                return {
                    "symbol": out_symbol,
                    "name": meta.get("shortName") or meta.get("longName") or out_symbol,
                    "price": price_f,
                    "prev_close": prev_close,
                    "day_low": day_low,
                    "day_high": day_high,
                    "w52_low": float(meta.get("fiftyTwoWeekLow") or day_low),
                    "w52_high": float(meta.get("fiftyTwoWeekHigh") or day_high),
                    "volume": int(meta.get("regularMarketVolume") or 0),
                }
            except Exception:
                return None

    async def _fetch_range_one(
        self,
        ticker_symbol: str,
        out_symbol: str,
        yahoo_range: str,
    ) -> Optional[Dict[str, Any]]:
        ticker = quote(ticker_symbol, safe="")
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range={yahoo_range}"
        async with self._sem:
            try:
                resp = await self._client.get(url)
                if resp.status_code != 200:
                    return None
                payload = resp.json()
                results = payload.get("chart", {}).get("result") or []
                if not results:
                    return None
                result = results[0]
                meta = result.get("meta") or {}
                q = (result.get("indicators", {}).get("quote") or [{}])[0]
                highs = q.get("high") or []
                lows = q.get("low") or []
                closes = q.get("close") or []
                vols = q.get("volume") or []

                bars = []
                for h, l, c, v in zip(highs, lows, closes, vols):
                    if c is None:
                        continue
                    cf = float(c)
                    hf = float(h) if h is not None else cf
                    lf = float(l) if l is not None else cf
                    vf = float(v) if v is not None else 0.0
                    bars.append((hf, lf, cf, vf))

                if not bars:
                    return None

                price_f = float(meta.get("regularMarketPrice") or bars[-1][2])
                # chartPreviousClose can refer to the latest session, not the selected
                # chart range. Use the first returned daily close as the range baseline.
                start_close = float(bars[0][2])
                period_high = max(b[0] for b in bars)
                period_low = min(b[1] for b in bars)
                total_vol = int(sum(b[3] for b in bars))

                cum_flow_inr = 0.0
                total_val_inr = 0.0
                for hf, lf, cf, vf in bars:
                    span = max(hf - lf, 0.01)
                    mfm = ((cf - lf) - (hf - cf)) / span
                    val_inr = cf * vf
                    total_val_inr += val_inr
                    cum_flow_inr += val_inr * mfm

                net_mfm = cum_flow_inr / total_val_inr if total_val_inr > 0 else 0.0
                return {
                    "symbol": out_symbol,
                    "name": meta.get("shortName") or meta.get("longName") or out_symbol,
                    "price": price_f,
                    "prev_close": start_close,
                    "day_low": period_low,
                    "day_high": period_high,
                    "w52_low": float(meta.get("fiftyTwoWeekLow") or period_low),
                    "w52_high": float(meta.get("fiftyTwoWeekHigh") or period_high),
                    "volume": total_vol,
                    "totalTradedValue": total_val_inr,
                    "est_flow_cr_override": round(cum_flow_inr / 1e7, 2),
                    "pressure_pct_override": min(100, max(8, round(abs(net_mfm) * 100))),
                }
            except Exception:
                return None

    @staticmethod
    def _parse_chart_candles(payload: Dict[str, Any]) -> Optional[List[Dict[str, Any]]]:
        results = payload.get("chart", {}).get("result") or []
        if not results:
            return None

        result = results[0]
        timestamps = result.get("timestamp") or []
        quote_data = (result.get("indicators", {}).get("quote") or [{}])[0]
        opens = quote_data.get("open") or []
        highs = quote_data.get("high") or []
        lows = quote_data.get("low") or []
        closes = quote_data.get("close") or []
        volumes = quote_data.get("volume") or []

        candles = []
        for ts, open_price, high, low, close, volume in zip(
            timestamps, opens, highs, lows, closes, volumes
        ):
            if any(value is None for value in (ts, open_price, high, low, close)):
                continue
            candles.append({
                "time": int(ts),
                "open": float(open_price),
                "high": float(high),
                "low": float(low),
                "close": float(close),
                "volume": int(volume or 0),
            })
        return candles or None

    async def _fetch_raw_chart_candles(
        self,
        ticker_symbol: str,
        interval: str,
        yahoo_range: str,
    ) -> Optional[List[Dict[str, Any]]]:
        ticker = quote(ticker_symbol, safe="")
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval={interval}&range={yahoo_range}"
        async with self._sem:
            try:
                resp = await self._client.get(url)
                if resp.status_code != 200:
                    return None
                return self._parse_chart_candles(resp.json())
            except Exception:
                return None

    async def _fetch_chart_candles(
        self,
        symbol: str,
        interval: str,
        yahoo_range: str,
    ) -> Optional[List[Dict[str, Any]]]:
        return await self._fetch_raw_chart_candles(f"{symbol}.NS", interval, yahoo_range)

    async def fetch_chart_series(
        self,
        symbol: str,
        interval: str = "1d",
        yahoo_range: str = "6mo",
    ) -> Optional[List[Dict[str, Any]]]:
        """Fetch OHLCV candles for one NSE-listed stock at a given interval and range."""
        return await self._fetch_chart_candles(symbol, interval=interval, yahoo_range=yahoo_range)

    async def fetch_intraday_chart(self, symbol: str) -> Optional[List[Dict[str, Any]]]:
        """Fetch 5-minute intraday candles for one NSE-listed stock."""
        return await self._fetch_chart_candles(symbol, interval="5m", yahoo_range="1d")

    async def fetch_daily_chart(
        self,
        symbol: str,
        yahoo_range: str = "2y",
    ) -> Optional[List[Dict[str, Any]]]:
        """Fetch daily OHLCV candles for one NSE-listed stock."""
        return await self._fetch_chart_candles(symbol, interval="1d", yahoo_range=yahoo_range)

    async def fetch_index_daily_chart(
        self,
        index_ticker: str = "^NSEI",
        yahoo_range: str = "2y",
    ) -> Optional[List[Dict[str, Any]]]:
        """Fetch daily OHLCV candles for a Yahoo index ticker such as ^NSEI."""
        return await self._fetch_raw_chart_candles(index_ticker, interval="1d", yahoo_range=yahoo_range)

    async def _ensure_crumb(self, force: bool = False) -> Optional[str]:
        async with self._crumb_lock:
            if not force and self._crumb and (time.monotonic() - self._crumb_ts) < 1800:
                return self._crumb
            if force:
                self._crumb = None
                self._crumb_ts = 0.0
            cookie_seeds = (
                ("https://fc.yahoo.com", {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}),
                ("https://finance.yahoo.com/quote/RELIANCE.NS", {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}),
            )
            for seed_url, seed_headers in cookie_seeds:
                try:
                    await self._client.get(seed_url, headers=seed_headers)
                except Exception:
                    continue
                for host in YAHOO_HOSTS:
                    try:
                        resp = await self._client.get(
                            f"{host}/v1/test/getcrumb",
                            headers={"Accept": "text/plain"},
                        )
                        if resp.status_code == 200:
                            crumb = resp.text.strip()
                            if crumb and "<" not in crumb and "{" not in crumb:
                                self._crumb = crumb
                                self._crumb_ts = time.monotonic()
                                return crumb
                    except Exception:
                        continue
            return None

    @staticmethod
    def _parse_quote_summary(payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        results = payload.get("quoteSummary", {}).get("result") or []
        if not results:
            return None
        root = results[0] or {}
        sd = root.get("summaryDetail") or {}
        ks = root.get("defaultKeyStatistics") or {}
        fd = root.get("financialData") or {}
        et = root.get("earningsTrend") or {}
        eh = root.get("earningsHistory") or {}
        inc_stmts = (root.get("incomeStatementHistory") or {}).get("incomeStatementHistory") or []
        bal_stmts = (root.get("balanceSheetHistory") or {}).get("balanceSheetStatements") or []
        cf_stmts = (root.get("cashflowStatementHistory") or {}).get("cashflowStatements") or []
        holders = root.get("majorHoldersBreakdown") or {}
        cal = (root.get("calendarEvents") or {}).get("earnings") or {}

        market_cap = _raw_num(sd.get("marketCap")) or _raw_num(ks.get("enterpriseValue"))
        fcf = _raw_num(fd.get("freeCashflow"))
        ocf = _raw_num(fd.get("operatingCashflow"))
        total_debt = _raw_num(fd.get("totalDebt"))
        total_cash = _raw_num(fd.get("totalCash"))
        ebitda = _raw_num(fd.get("ebitda"))

        fcf_yield = round((fcf / market_cap) * 100.0, 2) if (fcf is not None and market_cap and market_cap > 0) else None
        net_debt_to_ebitda = (
            round((total_debt - (total_cash or 0.0)) / ebitda, 2)
            if (total_debt is not None and ebitda and ebitda > 0)
            else None
        )

        # Latest and historical statement derivations
        latest_inc = inc_stmts[0] if inc_stmts else {}
        latest_bal = bal_stmts[0] if bal_stmts else {}
        latest_cf = cf_stmts[0] if cf_stmts else {}

        net_income = _raw_num(latest_inc.get("netIncome")) or _raw_num(latest_cf.get("netIncome"))
        ebit = _raw_num(latest_inc.get("ebit")) or _raw_num(latest_inc.get("operatingIncome"))
        interest_exp = _raw_num(latest_inc.get("interestExpense"))
        total_assets = _raw_num(latest_bal.get("totalAssets"))
        curr_liab = _raw_num(latest_bal.get("totalCurrentLiabilities"))

        roce: Optional[float] = None
        if ebit is not None and total_assets is not None and curr_liab is not None:
            cap_employed = total_assets - curr_liab
            if cap_employed > 0:
                roce = round((ebit / cap_employed) * 100.0, 2)

        icr: Optional[float] = None
        if ebit is not None and interest_exp is not None and abs(interest_exp) > 0:
            icr = round(ebit / abs(interest_exp), 2)

        cfo_to_pat: Optional[float] = None
        if ocf is not None and net_income is not None and net_income > 0:
            cfo_to_pat = round(ocf / net_income, 2)
        else:
            cf_ocf = _raw_num(latest_cf.get("totalCashFromOperatingActivities"))
            if cf_ocf is not None and net_income is not None and net_income > 0:
                cfo_to_pat = round(cf_ocf / net_income, 2)

        cfo_pat_ratios: List[float] = []
        fcf_positive_years = 0
        fcf_total_years = 0
        for idx, cf_row in enumerate(cf_stmts[:3]):
            row_ocf = _raw_num(cf_row.get("totalCashFromOperatingActivities"))
            row_capex = _raw_num(cf_row.get("capitalExpenditures"))
            row_ni = _raw_num(cf_row.get("netIncome"))
            if row_ni is None and idx < len(inc_stmts):
                row_ni = _raw_num(inc_stmts[idx].get("netIncome"))
            if row_ocf is not None and row_ni is not None and row_ni > 0:
                cfo_pat_ratios.append(row_ocf / row_ni)
            if row_ocf is not None and row_capex is not None:
                fcf_total_years += 1
                if (row_ocf - abs(row_capex)) > 0:
                    fcf_positive_years += 1
        cfo_to_pat_3y = round(sum(cfo_pat_ratios) / len(cfo_pat_ratios), 2) if cfo_pat_ratios else cfo_to_pat

        # Operating margin 3Y average & delta (bps)
        opm_now = _raw_num(fd.get("operatingMargins"))
        opm_hist: List[float] = []
        for row in inc_stmts[:3]:
            rev = _raw_num(row.get("totalRevenue"))
            op_inc = _raw_num(row.get("operatingIncome"))
            if rev and op_inc is not None and rev > 0:
                opm_hist.append(op_inc / rev)
        opm_3y_avg = (sum(opm_hist) / len(opm_hist)) if opm_hist else None
        opm_delta_bps = (
            round((opm_now - opm_3y_avg) * 10000.0, 0)
            if (opm_now is not None and opm_3y_avg is not None)
            else None
        )

        # 3Y Revenue & Net Income CAGR
        revs = [_raw_num(r.get("totalRevenue")) for r in inc_stmts]
        revs = [r for r in revs if r is not None]
        rev_cagr_3y = _cagr(revs[0], revs[-1], len(revs) - 1) if len(revs) >= 2 else None

        nis = [_raw_num(r.get("netIncome")) for r in inc_stmts]
        nis = [n for n in nis if n is not None]
        eps_cagr_3y = _cagr(nis[0], nis[-1], len(nis) - 1) if len(nis) >= 2 else None

        # Share count dilution CAGR
        shares_hist = [_raw_num(b.get("commonStock")) for b in bal_stmts]
        shares_hist = [s for s in shares_hist if s is not None]
        share_count_cagr = (
            _cagr(shares_hist[0], shares_hist[-1], len(shares_hist) - 1)
            if len(shares_hist) >= 2
            else None
        )

        # Earnings trend: NTM growth, 2Y CAGR, 90d EPS revision
        trend_list = et.get("trend") or []
        trend_0y = next((t for t in trend_list if t.get("period") == "0y"), None)
        trend_1y = next((t for t in trend_list if t.get("period") == "+1y"), None)
        chosen_trend = trend_1y or trend_0y or {}
        fwd_eps_growth = _raw_num(chosen_trend.get("growth"))
        if fwd_eps_growth is None:
            fwd_eps_growth = _raw_num(fd.get("earningsGrowth"))

        trend_0q = next((t for t in trend_list if t.get("period") == "0q"), None)
        eps_rev_90d_pct: Optional[float] = None
        for candidate in (trend_0y, chosen_trend, trend_0q):
            if not candidate:
                continue
            eps_est = candidate.get("epsTrend") or candidate.get("epsEstimate") or {}
            eps_curr = _raw_num(eps_est.get("current"))
            eps_90d = _raw_num(eps_est.get("90daysAgo"))
            # Yahoo emits current=0.0 when annual consensus was cleared; skip zero placeholders.
            if eps_curr is not None and abs(eps_curr) > 1e-6 and eps_90d is not None and abs(eps_90d) > 1e-6:
                eps_rev_90d_pct = round(((eps_curr - eps_90d) / abs(eps_90d)) * 100.0, 2)
                break

        # Latest quarterly EPS surprise
        hist_list = eh.get("history") or []
        latest_surprise = _raw_num(hist_list[-1].get("surprisePercent")) if hist_list else None

        # Next earnings date
        next_earnings_date: Optional[str] = None
        days_to_earnings: Optional[int] = None
        earn_dates = cal.get("earningsDate") or []
        if earn_dates:
            ts = _raw_num(earn_dates[0])
            if ts is not None:
                dt = datetime.fromtimestamp(ts, tz=IST).date()
                next_earnings_date = dt.isoformat()
                days_to_earnings = (dt - datetime.now(IST).date()).days

        div_yield = _raw_num(sd.get("dividendYield"))
        payout = _raw_num(sd.get("payoutRatio"))
        roe = _raw_num(fd.get("returnOnEquity"))
        roa = _raw_num(fd.get("returnOnAssets"))
        ebitda_margin = _raw_num(fd.get("ebitdaMargins"))
        rev_growth = _raw_num(fd.get("revenueGrowth"))
        insider_pct = _raw_num(holders.get("insidersPercentHeld"))
        inst_pct = _raw_num(holders.get("institutionsPercentHeld"))

        return {
            "trailing_pe": _raw_num(sd.get("trailingPE")),
            "forward_pe": _raw_num(sd.get("forwardPE")) or _raw_num(ks.get("forwardPE")),
            "peg_ratio": _raw_num(ks.get("pegRatio")),
            "price_to_book": _raw_num(ks.get("priceToBook")),
            "ev_to_ebitda": _raw_num(ks.get("enterpriseToEbitda")),
            "market_cap": market_cap,
            "beta": _raw_num(sd.get("beta")) or _raw_num(ks.get("beta")),
            "dividend_yield_pct": round(div_yield * 100.0, 2) if div_yield is not None else None,
            "payout_ratio_pct": round(payout * 100.0, 2) if payout is not None else None,
            "target_mean_price": _raw_num(fd.get("targetMeanPrice")),
            "target_high_price": _raw_num(fd.get("targetHighPrice")),
            "target_low_price": _raw_num(fd.get("targetLowPrice")),
            "roe_pct": round(roe * 100.0, 2) if roe is not None else None,
            "roa_pct": round(roa * 100.0, 2) if roa is not None else None,
            "roce_pct": roce,
            "ebitda_margin_pct": round(ebitda_margin * 100.0, 2) if ebitda_margin is not None else None,
            "opm_pct": round(opm_now * 100.0, 2) if opm_now is not None else None,
            "opm_delta_bps": opm_delta_bps,
            "fcf_yield_pct": fcf_yield,
            "free_cash_flow": fcf,
            # Current totalCash (Yahoo financialData). This is a *different*
            # figure from the annual balance-sheet cash below; the merged
            # fundamentals keep exactly one of them — see
            # fetch_stock_fundamentals — so the UI never shows two cash
            # numbers for the same company.
            "cash_cr": round(total_cash / 1e7, 2) if total_cash is not None else None,
            "cfo_to_pat": cfo_to_pat,
            "cfo_to_pat_3y": cfo_to_pat_3y,
            "fcf_positive_years": fcf_positive_years,
            "fcf_total_years": fcf_total_years,
            "net_debt_to_ebitda": net_debt_to_ebitda,
            "icr": icr,
            "rev_growth_pct": round(rev_growth * 100.0, 2) if rev_growth is not None else None,
            "rev_cagr_3y_pct": round(rev_cagr_3y, 2) if rev_cagr_3y is not None else None,
            "fwd_eps_growth_pct": round(fwd_eps_growth * 100.0, 2) if fwd_eps_growth is not None else None,
            "eps_cagr_3y_pct": round(eps_cagr_3y, 2) if eps_cagr_3y is not None else None,
            "eps_revision_90d_pct": eps_rev_90d_pct,
            "latest_eps_surprise_pct": round(latest_surprise * 100.0, 2) if latest_surprise is not None else None,
            "share_count_cagr_pct": round(share_count_cagr, 2) if share_count_cagr is not None else None,
            "insider_pct": round(insider_pct * 100.0, 2) if insider_pct is not None else None,
            "institution_pct": round(inst_pct * 100.0, 2) if inst_pct is not None else None,
            "next_earnings_date": next_earnings_date,
            "days_to_earnings": days_to_earnings,
        }

    @staticmethod
    def _parse_timeseries_fundamentals(payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Parse Yahoo fundamentals-timeseries payload into annual & ratio metrics."""
        results = payload.get("timeseries", {}).get("result") or []
        if not results:
            return None

        by_type: Dict[str, Dict[str, float]] = {}
        for item in results:
            if not isinstance(item, dict):
                continue
            types = (item.get("meta") or {}).get("type") or []
            if not types:
                continue
            key = str(types[0])
            entries = item.get(key) or []
            date_map: Dict[str, float] = {}
            for row in entries:
                if not isinstance(row, dict):
                    continue
                as_of = str(row.get("asOfDate") or "").strip()
                val = _raw_num(row.get("reportedValue"))
                if as_of and val is not None:
                    date_map[as_of] = val
            if date_map:
                by_type[key] = dict(sorted(date_map.items()))

        if not by_type:
            return None

        def _series(name: str) -> List[tuple[str, float]]:
            return list((by_type.get(name) or {}).items())

        def _latest(name: str) -> Optional[float]:
            pts = _series(name)
            return pts[-1][1] if pts else None

        revs = _series("annualTotalRevenue")
        nis = _series("annualNetIncome")
        op_incs = _series("annualOperatingIncome")
        ebits = _series("annualEBIT")
        ebitdas = _series("annualEBITDA")
        int_exps = _series("annualInterestExpense")
        assets_map = by_type.get("annualTotalAssets") or {}
        curr_liab_map = by_type.get("annualCurrentLiabilities") or {}
        ebit_map = by_type.get("annualEBIT") or {}
        int_map = by_type.get("annualInterestExpense") or {}
        rev_map = by_type.get("annualTotalRevenue") or {}
        op_inc_map = by_type.get("annualOperatingIncome") or {}
        ni_map = by_type.get("annualNetIncome") or {}
        ocf_map = by_type.get("annualOperatingCashFlow") or {}
        fcf_map = by_type.get("annualFreeCashFlow") or {}
        capex_map = by_type.get("annualCapitalExpenditure") or {}

        # ROCE = EBIT / (Total Assets - Current Liabilities) on latest shared annual date
        roce_pct: Optional[float] = None
        for dt in sorted(ebit_map.keys(), reverse=True):
            eb = ebit_map.get(dt)
            ta = assets_map.get(dt)
            cl = curr_liab_map.get(dt)
            if eb is not None and ta is not None and cl is not None and (ta - cl) > 0:
                roce_pct = round((eb / (ta - cl)) * 100.0, 2)
                break

        # Interest Coverage Ratio = EBIT / |Interest Expense|
        icr: Optional[float] = None
        for dt in sorted(ebit_map.keys(), reverse=True):
            eb = ebit_map.get(dt)
            ie = int_map.get(dt)
            if eb is not None and ie is not None and abs(ie) > 0:
                icr = round(eb / abs(ie), 2)
                break

        # OPM & 3Y OPM delta (bps)
        opm_hist: List[float] = []
        for dt in sorted(rev_map.keys()):
            r_val = rev_map.get(dt)
            o_val = op_inc_map.get(dt)
            if r_val and o_val is not None and r_val > 0:
                opm_hist.append(o_val / r_val)
        opm_pct = round(opm_hist[-1] * 100.0, 2) if opm_hist else None
        opm_3y = opm_hist[-3:]
        opm_delta_bps = (
            round((opm_3y[-1] - (sum(opm_3y) / len(opm_3y))) * 10000.0, 0)
            if len(opm_3y) >= 2
            else None
        )

        # EBITDA margin, ROE, ROA fallbacks
        ebitda_margin_pct: Optional[float] = None
        if ebitdas:
            dt_e, val_e = ebitdas[-1]
            r_e = rev_map.get(dt_e)
            if r_e and r_e > 0:
                ebitda_margin_pct = round((val_e / r_e) * 100.0, 2)

        equity_map = by_type.get("annualStockholdersEquity") or {}
        roe_pct: Optional[float] = None
        for dt in sorted(ni_map.keys(), reverse=True):
            ni_v = ni_map.get(dt)
            eq_v = equity_map.get(dt)
            if ni_v is not None and eq_v is not None and eq_v > 0:
                roe_pct = round((ni_v / eq_v) * 100.0, 2)
                break

        roa_pct: Optional[float] = None
        for dt in sorted(ni_map.keys(), reverse=True):
            ni_v = ni_map.get(dt)
            ta_v = assets_map.get(dt)
            if ni_v is not None and ta_v is not None and ta_v > 0:
                roa_pct = round((ni_v / ta_v) * 100.0, 2)
                break

        # Cash conversion & FCF consistency (up to last 3 years)
        cfo_pat_ratios: List[float] = []
        fcf_positive_years = 0
        fcf_total_years = 0
        all_cf_dates = sorted(set(ocf_map.keys()) | set(fcf_map.keys()))
        for dt in all_cf_dates[-3:]:
            ocf_v = ocf_map.get(dt)
            ni_v = ni_map.get(dt)
            if ocf_v is not None and ni_v is not None and ni_v > 0:
                cfo_pat_ratios.append(ocf_v / ni_v)
            fcf_v = fcf_map.get(dt)
            if fcf_v is None and ocf_v is not None and dt in capex_map:
                fcf_v = ocf_v - abs(capex_map[dt])
            if fcf_v is not None:
                fcf_total_years += 1
                if fcf_v > 0:
                    fcf_positive_years += 1

        cfo_to_pat = round(cfo_pat_ratios[-1], 2) if cfo_pat_ratios else None
        cfo_to_pat_3y = (
            round(sum(cfo_pat_ratios) / len(cfo_pat_ratios), 2) if cfo_pat_ratios else None
        )

        latest_fcf = _latest("annualFreeCashFlow")
        if latest_fcf is None and all_cf_dates:
            last_dt = all_cf_dates[-1]
            if last_dt in ocf_map and last_dt in capex_map:
                latest_fcf = ocf_map[last_dt] - abs(capex_map[last_dt])

        # Leverage
        latest_debt = _latest("annualTotalDebt")
        latest_cash = _latest("annualCashAndCashEquivalents")
        # Single cash definition for this source: latest annual balance-sheet
        # Cash & Cash Equivalents, with its fiscal date. (Do not mix this
        # with quoteSummary totalCash — that is a different, current figure
        # and showing both is what produced two conflicting cash numbers.)
        cash_dates = sorted((by_type.get("annualCashAndCashEquivalents") or {}).keys())
        latest_cash_as_of = cash_dates[-1] if cash_dates and latest_cash is not None else None
        latest_ebitda = _latest("annualEBITDA")
        net_debt_to_ebitda = (
            round((latest_debt - (latest_cash or 0.0)) / latest_ebitda, 2)
            if (latest_debt is not None and latest_ebitda and latest_ebitda > 0)
            else None
        )

        # Growth CAGRs (take up to last 4 annual points -> max 3Y span)
        rev_vals = [v for _, v in revs[-4:]]
        rev_growth_pct = (
            round(((rev_vals[-1] - rev_vals[-2]) / rev_vals[-2]) * 100.0, 2)
            if len(rev_vals) >= 2 and rev_vals[-2] > 0
            else None
        )
        rev_cagr_3y = _cagr(rev_vals[-1], rev_vals[0], len(rev_vals) - 1) if len(rev_vals) >= 2 else None

        ni_vals = [v for _, v in nis[-4:]]
        eps_cagr_3y = _cagr(ni_vals[-1], ni_vals[0], len(ni_vals) - 1) if len(ni_vals) >= 2 else None

        shares_series = _series("annualOrdinarySharesNumber") or _series("annualShareIssued")
        share_vals = [v for _, v in shares_series[-4:]]
        share_cagr = _cagr(share_vals[-1], share_vals[0], len(share_vals) - 1) if len(share_vals) >= 2 else None

        trailing_pe = _latest("quarterlyPeRatio")
        price_to_book = _latest("quarterlyPbRatio")
        ev_to_ebitda = (
            _latest("trailingEnterprisesValueEBITDARatio")
            or _latest("quarterlyEnterprisesValueEBITDARatio")
        )

        annual_dates = sorted(set(rev_map.keys()) | set(ni_map.keys()))[-5:]
        annual_financials = []
        for dt in annual_dates:
            r_v = rev_map.get(dt)
            n_v = ni_map.get(dt)
            o_v = op_inc_map.get(dt)
            f_v = fcf_map.get(dt)
            if f_v is None and dt in ocf_map and dt in capex_map:
                f_v = ocf_map[dt] - abs(capex_map[dt])
            annual_financials.append({
                "year": dt[:4],
                "date": dt,
                "revenue_cr": round(r_v / 1e7, 1) if r_v is not None else None,
                "net_income_cr": round(n_v / 1e7, 1) if n_v is not None else None,
                "op_income_cr": round(o_v / 1e7, 1) if o_v is not None else None,
                "fcf_cr": round(f_v / 1e7, 1) if f_v is not None else None,
            })

        return {
            "trailing_pe": round(trailing_pe, 2) if trailing_pe is not None else None,
            "price_to_book": round(price_to_book, 2) if price_to_book is not None else None,
            "ev_to_ebitda": round(ev_to_ebitda, 2) if ev_to_ebitda is not None else None,
            "roe_pct": roe_pct,
            "roa_pct": roa_pct,
            "roce_pct": roce_pct,
            "ebitda_margin_pct": ebitda_margin_pct,
            "opm_pct": opm_pct,
            "opm_delta_bps": opm_delta_bps,
            "free_cash_flow": latest_fcf,
            "cash_cr": round(latest_cash / 1e7, 2) if latest_cash is not None else None,
            "cash_as_of": latest_cash_as_of,
            "cfo_to_pat": cfo_to_pat,
            "cfo_to_pat_3y": cfo_to_pat_3y,
            "fcf_positive_years": fcf_positive_years,
            "fcf_total_years": fcf_total_years,
            "net_debt_to_ebitda": net_debt_to_ebitda,
            "icr": icr,
            "rev_growth_pct": rev_growth_pct,
            "rev_cagr_3y_pct": round(rev_cagr_3y, 2) if rev_cagr_3y is not None else None,
            "eps_cagr_3y_pct": round(eps_cagr_3y, 2) if eps_cagr_3y is not None else None,
            "share_count_cagr_pct": round(share_cagr, 2) if share_cagr is not None else None,
            "annual_financials": annual_financials,
        }

    @staticmethod
    def _parse_screener_html(html: str) -> Optional[Dict[str, Any]]:
        """Parse public Screener.in HTML ratios, growth tables, and shareholding."""
        if not html or "Market Cap" not in html:
            return None

        def _parse_scalar(txt: str) -> Optional[float]:
            cleaned = re.sub(r"[^0-9.\-]", "", txt or "")
            if not cleaned or cleaned in ("-", ".", "-."):
                return None
            try:
                return float(cleaned)
            except ValueError:
                return None

        ratios: Dict[str, float] = {}
        for name_raw, val_raw in re.findall(
            r'<span class="name">\s*([^<]+?)\s*</span>.*?<span class="number">([^<]*)</span>',
            html,
            re.S,
        ):
            name = re.sub(r"\s+", " ", name_raw).strip().lower()
            num = _parse_scalar(val_raw)
            if num is not None and name not in ratios:
                ratios[name] = num

        if not ratios:
            return None

        out: Dict[str, Any] = {}
        if "market cap" in ratios and ratios["market cap"] > 0:
            out["market_cap"] = round(ratios["market cap"] * 1e7, 2)
        if "stock p/e" in ratios:
            out["trailing_pe"] = round(ratios["stock p/e"], 2)
        if "current price" in ratios and "book value" in ratios and ratios["book value"] > 0:
            out["price_to_book"] = round(ratios["current price"] / ratios["book value"], 2)
        if "dividend yield" in ratios:
            out["dividend_yield_pct"] = round(ratios["dividend yield"], 2)
        if "roce" in ratios:
            out["roce_pct"] = round(ratios["roce"], 2)
        if "roe" in ratios:
            out["roe_pct"] = round(ratios["roe"], 2)

        for tbl_html in re.findall(r'<table class="ranges-table">(.*?)</table>', html, re.S):
            title_m = re.search(r"<th[^>]*>(.*?)</th>", tbl_html, re.S)
            title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", title_m.group(1))).strip().lower() if title_m else ""
            rows = {
                re.sub(r"\s+", " ", k).strip().rstrip(":").lower(): _parse_scalar(v)
                for k, v in re.findall(r"<tr>\s*<td>(.*?)</td>\s*<td>(.*?)</td>\s*</tr>", tbl_html, re.S)
            }
            if "sales growth" in title:
                if rows.get("ttm") is not None:
                    out["rev_growth_pct"] = round(rows["ttm"], 2)
                if rows.get("3 years") is not None:
                    out["rev_cagr_3y_pct"] = round(rows["3 years"], 2)
            elif "profit growth" in title:
                if rows.get("3 years") is not None:
                    out["eps_cagr_3y_pct"] = round(rows["3 years"], 2)

        sh_sec = re.search(r'id="shareholding"(.*?)</section>', html, re.S)
        if sh_sec:
            sh_rows = re.findall(r"<tr[^>]*>\s*<td[^>]*>(.*?)</td>(.*?)</tr>", sh_sec.group(1), re.S)
            for name_html, rest in sh_rows:
                row_name = re.sub(r"&nbsp;|\+", " ", re.sub(r"<[^>]+>", "", name_html)).strip().lower()
                vals = [
                    _parse_scalar(re.sub(r"<[^>]+>", "", v))
                    for v in re.findall(r"<td[^>]*>(.*?)</td>", rest, re.S)
                ]
                latest_val = next((v for v in reversed(vals) if v is not None), None)
                if latest_val is None:
                    continue
                if row_name.startswith("promoters") and "insider_pct" not in out:
                    out["insider_pct"] = round(latest_val, 2)
                elif row_name.startswith("fiis") and "fii_pct" not in out:
                    out["fii_pct"] = round(latest_val, 2)
                elif row_name.startswith("diis") and "dii_pct" not in out:
                    out["dii_pct"] = round(latest_val, 2)

        if "fii_pct" in out or "dii_pct" in out:
            out["institution_pct"] = round((out.get("fii_pct") or 0.0) + (out.get("dii_pct") or 0.0), 2)

        return out or None

    async def _fetch_quote_summary(self, ticker: str) -> Optional[Dict[str, Any]]:
        """Fetch Yahoo quoteSummary across query1/query2 with cookie+crumb."""
        crumb = await self._ensure_crumb()
        if not crumb:
            return None
        for host in YAHOO_HOSTS:
            url = f"{host}/v10/finance/quoteSummary/{ticker}?modules={YAHOO_SUMMARY_MODULES}&crumb={quote(crumb, safe='')}"
            try:
                async with self._sem:
                    resp = await self._client.get(url)
                    if resp.status_code in (401, 403):
                        refreshed = await self._ensure_crumb(force=True)
                        if not refreshed:
                            continue
                        crumb = refreshed
                        url = f"{host}/v10/finance/quoteSummary/{ticker}?modules={YAHOO_SUMMARY_MODULES}&crumb={quote(crumb, safe='')}"
                        resp = await self._client.get(url)
                    if resp.status_code != 200:
                        continue
                    parsed = self._parse_quote_summary(resp.json())
                    if parsed:
                        return parsed
            except Exception:
                continue
        return None

    async def _fetch_timeseries_fundamentals(self, ticker: str) -> Optional[Dict[str, Any]]:
        """Fetch Yahoo fundamentals-timeseries (no crumb required) across query1/query2."""
        p2 = int(time.time()) + 86400 * 30
        p1 = p2 - 86400 * 365 * 6
        for host in YAHOO_HOSTS:
            url = (
                f"{host}/ws/fundamentals-timeseries/v1/finance/timeseries/{ticker}"
                f"?type={YAHOO_TIMESERIES_TYPES}&period1={p1}&period2={p2}"
            )
            try:
                async with self._sem:
                    resp = await self._client.get(url)
                    if resp.status_code != 200:
                        continue
                    parsed = self._parse_timeseries_fundamentals(resp.json())
                    if parsed:
                        return parsed
            except Exception:
                continue
        return None

    async def _fetch_screener_fundamentals(self, symbol: str) -> Optional[Dict[str, Any]]:
        """Fetch Screener.in consolidated/standalone fundamentals as secondary fallback."""
        clean_sym = quote(symbol.strip().upper(), safe="")
        urls = (
            f"https://www.screener.in/company/{clean_sym}/consolidated/",
            f"https://www.screener.in/company/{clean_sym}/",
        )
        headers = {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}
        for url in urls:
            try:
                async with self._sem:
                    resp = await self._client.get(url, headers=headers)
                    if resp.status_code != 200:
                        continue
                    parsed = self._parse_screener_html(resp.text)
                    if parsed:
                        return parsed
            except Exception:
                continue
        return None

    async def fetch_stock_fundamentals(self, symbol: str) -> Optional[Dict[str, Any]]:
        """Fetch fundamentals from Yahoo quoteSummary, timeseries, and Screener fallback; never raises."""
        norm_sym = symbol.strip().upper()
        ticker = quote(f"{norm_sym}.NS", safe="")
        qs_res, ts_res, scr_res = await asyncio.gather(
            self._fetch_quote_summary(ticker),
            self._fetch_timeseries_fundamentals(ticker),
            self._fetch_screener_fundamentals(norm_sym),
            return_exceptions=True,
        )
        qs = qs_res if isinstance(qs_res, dict) else {}
        ts = ts_res if isinstance(ts_res, dict) else {}
        scr = scr_res if isinstance(scr_res, dict) else {}

        if not qs and not ts and not scr:
            return None

        merged: Dict[str, Any] = {}
        # Prefer statement-derived historical metrics from timeseries over deprecated quoteSummary statements
        ts_priority_keys = {
            "roce_pct",
            "icr",
            "opm_delta_bps",
            "cfo_to_pat",
            "cfo_to_pat_3y",
            "fcf_positive_years",
            "fcf_total_years",
            "rev_cagr_3y_pct",
            "eps_cagr_3y_pct",
            "share_count_cagr_pct",
            "annual_financials",
        }
        all_keys = set(qs.keys()) | set(ts.keys()) | set(scr.keys())
        for key in all_keys:
            if key in ts_priority_keys:
                if key in ("fcf_positive_years", "fcf_total_years"):
                    ts_tot = ts.get("fcf_total_years") or 0
                    qs_tot = qs.get("fcf_total_years") or 0
                    merged[key] = ts.get(key) if ts_tot > 0 else (qs.get(key) if qs_tot > 0 else 0)
                else:
                    merged[key] = (
                        ts.get(key)
                        if ts.get(key) is not None
                        else (qs.get(key) if qs.get(key) is not None else scr.get(key))
                    )
            else:
                merged[key] = (
                    qs.get(key)
                    if qs.get(key) is not None
                    else (ts.get(key) if ts.get(key) is not None else scr.get(key))
                )

        # One cash definition for the whole app. The dated annual
        # balance-sheet Cash & Cash Equivalents (timeseries) wins; Yahoo's
        # current totalCash is only a fallback when no annual figure
        # exists. `cash_source` records which one was used, so a reader can
        # tell why the number is what it is instead of seeing two different
        # cash figures in different tabs.
        if ts.get("cash_cr") is not None:
            merged["cash_cr"] = ts["cash_cr"]
            merged["cash_as_of"] = ts.get("cash_as_of")
            merged["cash_source"] = "Latest annual balance sheet"
        elif qs.get("cash_cr") is not None:
            merged["cash_cr"] = qs["cash_cr"]
            merged["cash_as_of"] = None
            merged["cash_source"] = "Yahoo totalCash (current)"
        else:
            merged["cash_cr"] = None
            merged["cash_as_of"] = None
            merged["cash_source"] = None

        # Recompute FCF yield if FCF & market cap came from different sources (e.g. timeseries + Screener)
        fcf = merged.get("free_cash_flow")
        mcap = merged.get("market_cap")
        if merged.get("fcf_yield_pct") is None and fcf is not None and mcap and mcap > 0:
            merged["fcf_yield_pct"] = round((fcf / mcap) * 100.0, 2)

        has_signal = any(
            v is not None and not (k in ("fcf_positive_years", "fcf_total_years") and v == 0)
            for k, v in merged.items()
        )
        return merged if has_signal else None

    async def fetch_range_quotes(
        self,
        ticker_to_symbol: Dict[str, str],
        yahoo_range: str,
    ) -> Dict[str, Dict[str, Any]]:
        """Fetch multi-day (5d / 1mo / 3mo) cumulative flow quotes keyed by Yahoo ticker."""
        items = list(ticker_to_symbol.items())
        tasks = [self._fetch_range_one(ticker, out_sym, yahoo_range) for ticker, out_sym in items]
        results = await asyncio.gather(*tasks)
        out: Dict[str, Dict[str, Any]] = {}
        for (ticker, _), quote_obj in zip(items, results):
            if quote_obj is not None:
                out[ticker] = quote_obj
        return out

    async def fetch_quotes_map(self, ticker_to_symbol: Dict[str, str]) -> Dict[str, Dict[str, Any]]:
        """Fetch quotes once per unique Yahoo ticker and return a map keyed by Yahoo ticker."""
        items = list(ticker_to_symbol.items())
        tasks = [self._fetch_one(ticker, out_sym) for ticker, out_sym in items]
        results = await asyncio.gather(*tasks)
        out: Dict[str, Dict[str, Any]] = {}
        for (ticker, _), quote_obj in zip(items, results):
            if quote_obj is not None:
                out[ticker] = quote_obj
        return out

    async def fetch_index_basket(
        self,
        index_ticker: str,
        index_symbol: str,
        symbols: Iterable[str],
    ) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for an index ticker and its constituent NSE symbols."""
        tasks = [self._fetch_one(index_ticker, index_symbol)]
        tasks.extend(self._fetch_one(f"{sym}.NS", sym) for sym in symbols)
        results = await asyncio.gather(*tasks)
        return [item for item in results if item is not None]

    async def fetch_nifty50(self, symbols: Iterable[str]) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for NIFTY 50 index (^NSEI) and its NSE symbols."""
        return await self.fetch_index_basket("^NSEI", "NIFTY 50", symbols)

    async def fetch_banknifty(self, symbols: Iterable[str]) -> List[Dict[str, Any]]:
        """Fetch latest quote snapshots for BANK NIFTY index (^NSEBANK) and its NSE symbols."""
        return await self.fetch_index_basket("^NSEBANK", "NIFTY BANK", symbols)

    async def close(self) -> None:
        await self._client.aclose()
