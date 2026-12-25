"""Backtest the swing engine over historical daily candles.

Runs the existing ``swing_engine.trades_for_symbol`` rules (default:
"VCP tightening break" with the "rr3_40" exit — 3R target or 40 days)
over Yahoo Finance 5y daily candles and prints, per symbol and overall:
closed trades, win rate, average win/loss in R, expectancy in R,
total R, average days held, and max drawdown (peak-to-trough of the
cumulative-R curve). All trades are net of the engine's round-trip
delivery cost model (~0.341% on Rs 1,00,000).

Usage:
    python backtest.py --symbols RELIANCE TCS INFY
    python backtest.py --symbols RELIANCE --strat "20-day breakout" --exit trail3
    python backtest.py --index NIFTY50            # all current constituents
    python backtest.py --index NIFTY50 --limit 10

Honest limits (see METHODOLOGY.md for the full list):
- Only *current* index constituents are tested — survivorship bias
  flatters the result; stocks that left the index are missing.
- In-sample: the strategy/exits were chosen looking at this history.
- Yahoo adjusted closes; no intraday slippage beyond the cost model.
- This backtests the swing engine only. The flow proxy, the 0-100
  scores and the INVEST/HOLD/SELL verdicts are NOT backtested.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_DIR = Path(__file__).parent
sys.path.insert(0, str(BASE_DIR))

from swing_engine import CANDIDATE_EXIT, CANDIDATE_STRAT, EXIT_NAMES, STRATEGIES, trades_for_symbol  # noqa: E402
from yahoo_client import YahooFinanceClient  # noqa: E402


def max_drawdown_r(r_values: List[float]) -> float:
    """Peak-to-trough decline of the cumulative-R curve (<= 0)."""
    peak = 0.0
    equity = 0.0
    worst = 0.0
    for r in r_values:
        equity += r
        peak = max(peak, equity)
        worst = min(worst, equity - peak)
    return round(worst, 2)


def summarize(trades: List[Dict[str, Any]]) -> Dict[str, Any]:
    closed = [t for t in trades if t.get("status") == "CLOSED"]
    r_vals = [float(t["R"]) for t in closed]
    wins = [r for r in r_vals if r > 0]
    losses = [r for r in r_vals if r <= 0]
    days = [int(t["days"]) for t in closed if t.get("days") is not None]
    return {
        "n": len(closed),
        "win_rate": round(100.0 * len(wins) / len(r_vals), 1) if r_vals else None,
        "avg_win_r": round(sum(wins) / len(wins), 2) if wins else None,
        "avg_loss_r": round(sum(losses) / len(losses), 2) if losses else None,
        "expectancy_r": round(sum(r_vals) / len(r_vals), 3) if r_vals else None,
        "total_r": round(sum(r_vals), 2) if r_vals else 0.0,
        "avg_days": round(sum(days) / len(days), 1) if days else None,
        "max_drawdown_r": max_drawdown_r(r_vals),
    }


def fmt(v: Optional[float], suffix: str = "") -> str:
    return "—" if v is None else f"{v}{suffix}"


def load_index_symbols(index_key: str) -> List[str]:
    mapping = {
        "NIFTY50": "nifty50_sectors.json",
        "BANKNIFTY": "banknifty_sectors.json",
        "NIFTY500": "nifty500_sectors.json",
    }
    fname = mapping.get(index_key.upper())
    if not fname:
        raise SystemExit(f"Unknown index {index_key!r}; choose from {sorted(mapping)}")
    data = json.loads((BASE_DIR / fname).read_text(encoding="utf-8"))
    return sorted(data.keys())


async def run(symbols: List[str], strat: str, exit_mode: str, yahoo_range: str) -> int:
    client = YahooFinanceClient()
    try:
        nifty = await client.fetch_index_daily_chart("^NSEI", yahoo_range=yahoo_range)
        if not nifty:
            print("ERROR: could not fetch Nifty 50 history from Yahoo Finance — "
                  "check network access and retry.", file=sys.stderr)
            return 1

        per_symbol: List[Dict[str, Any]] = []
        all_closed: List[Dict[str, Any]] = []
        skipped: List[str] = []

        for sym in symbols:
            daily = await client.fetch_daily_chart(sym, yahoo_range=yahoo_range)
            if not daily:
                skipped.append(f"{sym} (no daily history)")
                continue
            res = trades_for_symbol(sym, daily, nifty, strat=strat, exit_mode=exit_mode)
            if res["summary"]["n"] == 0 and not res["trades"]:
                skipped.append(f"{sym} (insufficient history: need 260+ trading days)")
                continue
            per_symbol.append({"symbol": sym, **summarize(res["trades"])})
            all_closed.extend(
                {**t, "symbol": sym} for t in res["trades"] if t.get("status") == "CLOSED"
            )

        if not per_symbol:
            print("ERROR: no symbol produced a backtest. Skipped: "
                  + "; ".join(skipped), file=sys.stderr)
            return 1

        all_closed.sort(key=lambda t: int(t.get("t_out") or 0))
        overall = summarize(all_closed)

        print(f"\nSwing backtest — strat={strat!r} exit={exit_mode} ({EXIT_NAMES[exit_mode]}) "
              f"range={yahoo_range} · R is net of ~0.341% round-trip costs")
        print(f"{'Symbol':<14}{'Trades':>7}{'Win%':>7}{'AvgWinR':>9}{'AvgLossR':>10}"
              f"{'ExpectR':>9}{'TotalR':>8}{'AvgDays':>8}{'MaxDDR':>8}")
        for row in per_symbol:
            print(f"{row['symbol']:<14}{row['n']:>7}{fmt(row['win_rate']):>7}"
                  f"{fmt(row['avg_win_r']):>9}{fmt(row['avg_loss_r']):>10}"
                  f"{fmt(row['expectancy_r']):>9}{fmt(row['total_r']):>8}"
                  f"{fmt(row['avg_days']):>8}{fmt(row['max_drawdown_r']):>8}")
        print(f"{'OVERALL':<14}{overall['n']:>7}{fmt(overall['win_rate']):>7}"
              f"{fmt(overall['avg_win_r']):>9}{fmt(overall['avg_loss_r']):>10}"
              f"{fmt(overall['expectancy_r']):>9}{fmt(overall['total_r']):>8}"
              f"{fmt(overall['avg_days']):>8}{fmt(overall['max_drawdown_r']):>8}")
        if skipped:
            print(f"\nSkipped ({len(skipped)}): " + "; ".join(skipped))
        print("\nLimits: current constituents only (survivorship bias); in-sample; "
              "Yahoo adjusted closes; swing engine only — flow proxy, scores and "
              "verdicts are NOT backtested. See METHODOLOGY.md §10.")
        return 0
    finally:
        await client.close()


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Backtest the swing engine (see METHODOLOGY.md §10).")
    parser.add_argument("--symbols", nargs="+", help="Symbols, e.g. RELIANCE TCS INFY")
    parser.add_argument("--index", default=None, help="Index constituents file: NIFTY50, BANKNIFTY, NIFTY500")
    parser.add_argument("--limit", type=int, default=None, help="Test only the first N symbols (alphabetical)")
    parser.add_argument("--strat", default=CANDIDATE_STRAT, choices=sorted(STRATEGIES),
                        help=f"Strategy (default: {CANDIDATE_STRAT})")
    parser.add_argument("--exit", dest="exit_mode", default=CANDIDATE_EXIT,
                        choices=sorted(EXIT_NAMES),
                        help=f"Exit rule (default: {CANDIDATE_EXIT})")
    parser.add_argument("--range", dest="yahoo_range", default="5y",
                        help="Yahoo history range, e.g. 2y, 5y (default: 5y)")
    args = parser.parse_args(argv)

    if args.symbols:
        symbols = [s.strip().upper() for s in args.symbols]
    elif args.index:
        symbols = load_index_symbols(args.index)
    else:
        symbols = load_index_symbols("NIFTY50")
    if args.limit:
        symbols = symbols[: args.limit]
    return asyncio.run(run(symbols, args.strat, args.exit_mode, args.yahoo_range))


if __name__ == "__main__":
    raise SystemExit(main())
