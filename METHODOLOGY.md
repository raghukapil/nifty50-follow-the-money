# Methodology — Nifty 50 "Follow the Money"

How this app turns prices into flows, scores and trade setups. Everything
below describes what the code in this repo actually does — no formula here
is aspirational. If a number on screen cannot be traced to a formula in
this file, treat it as a bug and report it.

> **Not investment advice.** This is a screening and research tool. It
> does not know your finances, risk tolerance or tax situation, and its
> scores have not been validated as predictors of future returns. See
> [Backtest](#backtest) for what has and has not been tested.

## 1. Data sources

| Data | Source | Notes |
| --- | --- | --- |
| Live index & constituent quotes | NSE (primary) | `nse_client.py`. If NSE blocks the server (HTTP 401/403), the backend falls back to Yahoo Finance and labels the snapshot `YAHOO_FINANCE`. |
| Historical daily candles (5y) | Yahoo Finance | Used for technicals, support/resistance and the swing engine. |
| Fundamentals | Yahoo Finance (quoteSummary + timeseries + Screener.in fallback), merged in `yahoo_client.fetch_stock_fundamentals` | Timeseries statement metrics win for ROCE, ICR, OPM, cash conversion, CAGRs and annual financials; otherwise quoteSummary wins, Screener.in fills gaps. |
| FII / DII daily cash flows | NSE, plus a manual log | Only the sessions actually fetched are stored (the log starts empty-ish and grows as the poller runs). The `+ Log / Update Day` form is a manual entry aid, not an audited feed — a bad manual entry corrupts the totals until deleted. |
| Bulk / block deals, insider & SAST | NSE | Normalised by `nse_client.normalize_deal_record`, deduplicated by `dedupe_deals`. |

## 2. The money-flow proxy ("estimated pressure")

This is the core idea of the app — and its biggest caveat.

### Formula

For each stock, from the day's traded value and the close's position in
the day's high–low range (`backend/flow_engine.py::compute_stock_flow`):

```
Money Flow Multiplier (MFM) = ((close − low) − (high − close)) / (high − low)
Estimated flow (₹ Cr)       = traded value (₹ Cr) × MFM
```

- MFM ranges from −1 (closed at the low) to +1 (closed at the high).
- Traded value is NSE's `totalTradedValue` when provided, else
  `price × volume`.
- `pressure_pct = clamp(|MFM| × 100, 8, 100)` — a display gauge only.
- A stock is labelled INFLOW when estimated flow ≥ 0, OUTFLOW otherwise.

### What it is not

**Estimated flow is not exchange-reported net buying or selling.** It
cannot distinguish institutional from retail flow, delivery-based buying
from intraday speculation, or a genuine block deal from a fund moving
shares between its own entities. It is a *proxy* for where money may be
pressing in or out. The app says so on screen; believe it.

### Aggregation — one source of truth

`build_flow_snapshot` deduplicates rows by symbol first (the last quote
wins — upstream feeds occasionally return a constituent twice), then:

- `breadth.net_flow_cr` = sum of all (deduplicated) stock flows.
- Each sector's `net_flow_cr` = sum of its own stocks' flows.
- The header total, the sector totals and the flow diagram's index node
  all render `breadth.net_flow_cr`, so they always agree. (Before the
  Dec 2026 fix, the diagram summed only the ≤12 stocks drawn on the
  canvas and disagreed with the header.)

### Day change — one source of truth

`change_pct` is derived from the displayed `price / prev_close` pair:

```
change_pct = (price − prev_close) / prev_close × 100
```

The provider's `pChange` is used only when no usable previous close is
supplied. This guarantees the rupee change (`price − prev_close`) and
the percentage shown next to it can never disagree in sign — which they
did before this fix.

## 3. Block / bulk deals — matched pairs are transfers

A bulk/block pair is flagged as an **inter-fund transfer** when the same
symbol, kind and trade date has a BUY and a SELL for the *same quantity
at the same price* (`nse_client.mark_transfer_pairs`). Example: on
24 Dec 2026, Valiant Capital Master Fund bought 68,025 Divi's shares at
₹12,888 while Valiant Mauritius sold exactly 68,025 at ₹12,888 — the
shares only changed hands between related entities.

- Both legs stay visible in the deals table, tagged **Transfer**.
- They are **excluded** from `deals_summary.net_buy_cr`,
  `net_sell_cr` and `net_value_cr`; their value is reported separately
  as `transfer_value_cr` / `transfer_count`.

## 4. Cash — one definition

Fundamentals arrive from three sources that each report a different
"cash" number. The app keeps exactly one (`yahoo_client`):

1. **Preferred:** latest annual balance-sheet *Cash & Cash Equivalents*
   (timeseries), with its fiscal date as `cash_as_of`.
2. **Fallback only:** Yahoo `totalCash` (current) when no annual figure
   exists.

`cash_source` records which one was used. The Balance Sheet tab shows
that single figure with its source and as-of date. A cash-flow-statement
closing balance is a different statement/period and is not shown as a
second cash number.

## 5. Scores (0–100)

Signal values map to points: `INVEST = 100, HOLD = 62, SELL = 20`
(`stock_advisor.SIGNAL_SCORE`). Rows with no data are `NEUTRAL` and are
excluded from the average; `coverage %` is the share of total weight
that had data.

### Fundamental score

Weighted average of per-metric signals (`_weighted_avg`):

| Metric | Weight | Metric | Weight |
| --- | --- | --- | --- |
| P/E vs sector / 25x | 7 | Revenue growth | 6 |
| P/B (banks) / PEG (others) | 6 | Forward EPS growth | 8 |
| EV/EBITDA (non-banks) | 5 | EPS revision (90d) | 6 |
| Fair value vs price | 7 | Net debt / EBITDA (non-banks) | 6 |
| ROCE | 10 | Payout ratio | 4 |
| Operating margin | 8 | Promoter pledge | 5 |
| Cash conversion CFO/PAT (non-banks) | 7 | | |

Total weight: 85 (non-banks), 67 (banks — EV/EBITDA, CFO and debt rows
do not apply). Each metric's INVEST/HOLD/SELL cut-offs are the
benchmarks shown in the metric rows themselves (e.g. ROCE ≥ 18% →
INVEST, ≥ 12% → HOLD).

### Technical score (0–100)

| Block | Points | Contents |
| --- | --- | --- |
| Trend & MA regime | 30 | MA stack, golden/death cross, distance vs 200-DMA, 200-DMA slope |
| Support, volatility & risk/reward | 25 | Position vs support zones, ATR%, risk:reward |
| Momentum & participation | 25 | RSI, RVOL, CMF, delivery % |
| Money flow & institutional | 20 | CMF, MFM, sector flow, FII futures longs, deal direction |

Each block is clamped to its own range; the total is the plain sum.
(The separate long-term technical score used inside the potential score
is clamped to 15–95.)

### 3–5Y potential score

- With fundamentals: `potential = round(0.75 × fundamental + 0.25 × long-term technical)`.
- Without fundamentals and in a severe collapse: `min(44, long-term technical)`.
- Without fundamentals otherwise: a 50–70 baseline scaled from the
  long-term technical score.

Pillar scores shown in the drawer are simple averages of the metric
signals inside each tab (Valuation, Growth & Quality, Balance Sheet,
Flow & Technicals, Governance).

## 6. Verdicts (3–5Y horizon)

Evaluated in order (`stock_advisor.build_stock_analysis`):

1. **SELL / EXIT** — a hard-sell reason exists (governance alert,
   promoter pledge > 20%, 3Y CFO/PAT < 0.50x for non-banks, leverage
   > 4x with interest cover < 2x, or a structural collapse: > 20%
   below the 200-DMA *and* negative 200-DMA slope *and* 60-day relative
   strength ≤ −12pp *and* CMF ≤ −0.15), **or** fundamental score < 42,
   **or** extreme overvaluation (upside ≤ −15% *and* PEG > 2.8 or
   forward EPS growth < 5%).
2. **INVEST** — not a sell, not in panic (RSI ≥ 28 or MFM ≥ −0.2),
   **and** potential ≥ 70, **or** potential ≥ 68 with upside ≥ 10%,
   **or** fundamental ≥ 68 with upside ≥ 10%.
3. **HOLD & AVERAGE** — all 4 averaging gates pass (see §8).
4. **HOLD — WAIT FOR S1** — gates 1 and 3 pass and potential ≥ 52.
5. **HOLD — DO NOT ADD** — anything else.

There is no WATCH or AVOID verdict in this codebase; the drawer shows
the five verdicts above.

## 7. Fair value

- **Fair value** = analyst consensus mean target (`target_mean_price`
  from Yahoo); bear = consensus low (else 0.85 × fair); bull =
  consensus high (else 1.15 × fair). `upside_pct` and margin of safety
  are measured against this consensus fair value.
- **Banks/financials without a consensus target:** justified P/B =
  `clamp((ROE − 8%) / (12% − 8%), 0.7, 4.5)`; fair value =
  `price × justified P/B / actual P/B`.
- **There is no DCF, Graham or earnings-power model in this repo.**
  If you see DCF/Graham numbers on a deployment of this app, they come
  from a different build — do not trust them against this code.

## 8. Playbook — entries, stops, averaging

Per stock (`stock_advisor` playbook, `technicals` levels):

- **Entry zone:** first support zone S1; **breakout trigger:** above
  the first resistance zone R1 with RVOL ≥ 1.5x.
- **Targets:** R1 high, then consensus fair value.
- **Hard stop (ATR-based):** `S2.low − 1.0 × ATR14`, else
  `S1.low − 1.5 × ATR14`, else `price − 2.0 × ATR14`.
- **Regime stop:** `200-DMA × 0.80` — the 3–5Y collapse exit (also
  requires ≤ −20% vs 200-DMA, negative slope and CMF ≤ −0.15).
- **Trailing trim:** trim 25–50% if distance above the 200-DMA exceeds
  +28% and RSI > 75; trail at 2.5 × ATR14.
- **Averaging gates (all 4 required):** (1) fundamentals intact —
  0 red flags, EPS revisions ≥ −5%, pledge ≤ 10%, fundamental ≥ 55;
  (2) at a support/value dip — inside S1/S2, ≤ 4% above the 200-DMA,
  or ≥ 10% below the 52-week high; (3) no falling knife — 52-week
  drawdown > −35%, distance vs 200-DMA > −18%, no panic distribution;
  (4) tranche spacing — steps of at least `max(1.5 × ATR, 4%)`,
  30/35/35% tranches, max 8–10% of portfolio in one stock.
- **Position sizing** (`position_size.py`, example at ₹1,00,000 capital
  and 1% risk, entry = breakout trigger, stop = hard stop):
  `qty = floor(risk budget / risk per share)`. Three numbers are kept
  apart and labelled as such — *cash deployed* (`qty × entry`) is not
  the amount at risk; *capital at risk* (`qty × (entry − stop)`) is
  capped by the risk budget; *cash remaining* is capital minus cash
  deployed. If one share already risks more than the budget, qty is 0
  with a warning — never round up.

## 9. Swing engine

`backend/swing_engine.py` — the systematic, backtestable part of the
app. The candidate strategy is the **VCP tightening break**; 22 other
strategies are available via the API (`/api/stocks/{symbol}/swing`).

### VCP entry (all required)

- 10-day range < 3.6 × ATR14 (tightening).
- Close ≥ 92% of the 252-day high and above the 10-day high.
- In an uptrend; volume > 1.3 × 20-day average volume.
- Entry next open; stop = 10-day low − 0.3 × ATR14.

### Relative strength & regime (computed, shown — not hard gates)

- `rs63` = stock 63-day return minus Nifty 63-day return.
- `mkt_up` = Nifty close above its 200-day SMA.
- Both are displayed on every swing read, but signals are **not**
  currently gated on them: a VCP setup can fire while `mkt_up` is
  false. Gating entries on the regime filter is a known follow-up, not
  a silent rule — see [Known gaps](#known-gaps).

### Exits

| Exit | Rule |
| --- | --- |
| `rr3_40` (default) | 3R target or 40 days, whichever first |
| `rr2_20` | 2R target or 20 days |
| `trail3` | 3-ATR trailing stop (moves to breakeven at +1R), max 120 days |
| `ema20` | Close under the 20 EMA, max 120 days |
| `time5` / `time10` | Fixed 5 / 10 day hold |
| `mr5` | Close above the 5 SMA (mean-reversion exit), max 10 days |

### Costs

Round-trip delivery cost ≈ **0.341% on ₹1,00,000** notional
(`cost_frac`): STT 0.20%, stamp duty 0.015%, transaction + SEBI
charges, DP charge ₹15.93, 0.10% slippage allowance, GST on charges.
Every backtested trade is net of this cost.

## 10. Backtest

`backend/backtest.py` runs the swing engine over historical daily
candles (Yahoo Finance, 5y) and prints, per symbol and overall: number
of closed trades, win rate, average win/loss (in R), expectancy (R),
total R, average days held and **max drawdown** (peak-to-trough of the
cumulative-R curve).

```bash
cd backend
python backtest.py --symbols RELIANCE TCS INFY --strat "VCP tightening break" --exit rr3_40
python backtest.py --index NIFTY50   # all current Nifty 50 constituents
```

**Honest limits — read before quoting any number from it:**

- It tests the *current* Nifty 50 constituents over the past 5 years:
  stocks that left the index (and their losing history) are missing —
  **survivorship bias** flatters the result.
- Yahoo adjusted closes; corporate actions are handled by Yahoo, not
  verified here.
- Entries use next-day open, exits use the day's open/low/high — no
  intraday slippage beyond the 0.10% allowance in the cost model.
- The strategy and exits were chosen looking at the same history the
  backtest runs on — **in-sample**; out-of-sample performance will
  differ.
- The backtest covers the swing engine only. The flow proxy, the
  0–100 scores and the INVEST/HOLD/SELL verdicts are **not backtested**
  and have no measured win rate.

## Known gaps

- The flow proxy is a same-day sentiment gauge, not measured
  institutional flow (§2). One-day rankings whipsaw; the app shows
  5-day / 1-month / 3-month ranges for that reason.
- Swing entries are not gated on the market regime (`mkt_up`) or on
  relative strength (§9).
- No portfolio-level rules: max positions, sector caps, or drawdown
  limits beyond the single-stock 8–10% cap and 1% risk per trade.
- FII/DII history only covers sessions actually fetched/logged, and
  manual log entries are editable by anyone with the admin token.
- The advisor's fair value is analyst consensus, not an intrinsic-value
  model — an expensive stock can still score INVEST if momentum and
  quality are strong; check the Valuation tab before acting.
