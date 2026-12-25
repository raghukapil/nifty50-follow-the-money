"""Pure-Python Swing System engine (ported from market-lab-main/lab/swing.py & swing_live.py)."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from technicals import normalize_daily_candles

IST = timezone(timedelta(hours=5, minutes=30))

CANDIDATE_STRAT = "VCP tightening break"
CANDIDATE_EXIT = "rr3_40"

EXIT_NAMES: Dict[str, str] = {
    "rr3_40": "3R or 40 days",
    "rr2_20": "2R or 20 days",
    "trail3": "3-ATR trailing stop",
    "ema20": "close under 20 EMA",
    "time5": "5 days",
    "time10": "10 days",
    "mr5": "close above 5 SMA",
}

EXIT_MAX_DAYS: Dict[str, int] = {
    "rr2_20": 20,
    "rr3_40": 40,
    "time5": 5,
    "time10": 10,
    "mr5": 10,
    "trail3": 120,
    "ema20": 120,
}


def cost_frac(notional: float = 100000.0) -> float:
    """Delivery (CNC) round-trip cost fraction (~0.341% on INR 1 lakh)."""
    stt = 0.002
    stamp = 0.00015
    txn = 2.0 * 0.0000297
    sebi = 2.0 * 0.000001
    dp = 15.93 / max(notional, 1.0)
    slip = 0.001
    gst = 0.18 * (txn + sebi + dp)
    return stt + stamp + txn + sebi + dp + gst + slip


COST = cost_frac()


def _rolling_sma(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    acc = sum(values[:period])
    out[period - 1] = acc / period
    for i in range(period, n):
        acc += values[i] - values[i - period]
        out[i] = acc / period
    return out


def _rolling_std(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 1 or n < period:
        return out
    for i in range(period - 1, n):
        win = values[i - period + 1 : i + 1]
        mean = sum(win) / period
        var = sum((x - mean) ** 2 for x in win) / (period - 1)
        out[i] = math.sqrt(max(var, 0.0))
    return out


def _ema(values: List[float], period: int) -> List[float]:
    n = len(values)
    if n == 0:
        return []
    alpha = 2.0 / (period + 1.0)
    out = [values[0]] * n
    for i in range(1, n):
        out[i] = alpha * values[i] + (1.0 - alpha) * out[i - 1]
    return out


def _rma(values: List[float], period: int) -> List[float]:
    n = len(values)
    if n == 0:
        return []
    alpha = 1.0 / max(period, 1)
    out = [values[0]] * n
    for i in range(1, n):
        out[i] = alpha * values[i] + (1.0 - alpha) * out[i - 1]
    return out


def _shifted_rolling_max(values: List[float], period: int) -> List[Optional[float]]:
    """Rolling max over [i - period, i - 1] (shifted by 1 bar)."""
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n <= period:
        return out
    for i in range(period, n):
        out[i] = max(values[i - period : i])
    return out


def _shifted_rolling_min(values: List[float], period: int) -> List[Optional[float]]:
    """Rolling min over [i - period, i - 1] (shifted by 1 bar)."""
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n <= period:
        return out
    for i in range(period, n):
        out[i] = min(values[i - period : i])
    return out


def _shifted_rolling_mean(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n <= period:
        return out
    acc = sum(values[:period])
    out[period] = acc / period
    for i in range(period + 1, n):
        acc += values[i - 1] - values[i - 1 - period]
        out[i] = acc / period
    return out


def _rolling_min_inc(values: List[Optional[float]], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    for i in range(period - 1, n):
        win = [v for v in values[i - period + 1 : i + 1] if v is not None]
        if len(win) == period:
            out[i] = min(win)
    return out


def _build_nifty_lookup(nifty_candles: Optional[List[Dict[str, Any]]]) -> Dict[str, Tuple[bool, Optional[float]]]:
    """Map IST date string YYYY-MM-DD -> (nifty_above_200sma, nifty_roc63)."""
    if not nifty_candles:
        return {}
    ordered = normalize_daily_candles(nifty_candles)
    closes = [float(b["close"]) for b in ordered]
    sma200 = _rolling_sma(closes, 200)
    lookup: Dict[str, Tuple[bool, Optional[float]]] = {}
    for i, bar in enumerate(ordered):
        day = datetime.fromtimestamp(int(bar["time"]), tz=IST).strftime("%Y-%m-%d")
        s200 = sma200[i]
        mkt_up = bool(s200 is not None and closes[i] > s200)
        roc63: Optional[float] = None
        if i >= 63 and closes[i - 63] > 0:
            roc63 = (closes[i] / closes[i - 63] - 1.0) * 100.0
        lookup[day] = (mkt_up, roc63)
    return lookup


def build_features(
    daily_candles: List[Dict[str, Any]],
    nifty_candles: Optional[List[Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    """Build daily technical feature arrays in pure Python for swing strategies."""
    ordered = [b for b in normalize_daily_candles(daily_candles) if (b.get("volume") or 0) > 0]
    if len(ordered) < 260:
        return None

    n = len(ordered)
    ts = [int(b["time"]) for b in ordered]
    dates = [datetime.fromtimestamp(t, tz=IST).strftime("%Y-%m-%d") for t in ts]
    o = [float(b["open"]) for b in ordered]
    h = [float(b["high"]) for b in ordered]
    l = [float(b["low"]) for b in ordered]
    c = [float(b["close"]) for b in ordered]
    v = [float(b["volume"]) for b in ordered]

    tr = [h[0] - l[0]]
    for i in range(1, n):
        tr.append(max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])))
    atr = _rma(tr, 14)

    sma5 = _rolling_sma(c, 5)
    sma20 = _rolling_sma(c, 20)
    sma50 = _rolling_sma(c, 50)
    sma200 = _rolling_sma(c, 200)
    ema10 = _ema(c, 10)
    ema12 = _ema(c, 12)
    ema20 = _ema(c, 20)
    ema26 = _ema(c, 26)
    ema50 = _ema(c, 50)
    macd = [ema12[i] - ema26[i] for i in range(n)]
    macds = _ema(macd, 9)

    gains = [0.0] + [max(c[i] - c[i - 1], 0.0) for i in range(1, n)]
    losses = [0.0] + [max(c[i - 1] - c[i], 0.0) for i in range(1, n)]
    rg2 = _rma(gains, 2)
    rl2 = _rma(losses, 2)
    rsi2 = [100.0 - 100.0 / (1.0 + rg2[i] / max(rl2[i], 1e-12)) for i in range(n)]

    # ADX(14) & DI+/DI-
    pdm = [0.0]
    mdm = [0.0]
    for i in range(1, n):
        up_m = h[i] - h[i - 1]
        dn_m = l[i - 1] - l[i]
        pdm.append(up_m if (up_m > dn_m and up_m > 0.0) else 0.0)
        mdm.append(dn_m if (dn_m > up_m and dn_m > 0.0) else 0.0)
    rp = _rma(pdm, 14)
    rm = _rma(mdm, 14)
    pdi = [100.0 * rp[i] / max(atr[i], 1e-12) for i in range(n)]
    mdi = [100.0 * rm[i] / max(atr[i], 1e-12) for i in range(n)]
    dx = [100.0 * abs(pdi[i] - mdi[i]) / max(pdi[i] + mdi[i], 1e-12) for i in range(n)]
    adx = _rma(dx, 14)

    # Supertrend(10, 3.0)
    atr10 = _rma(tr, 10)
    st_dir = [1] * n
    st_line = [c[0]] * n
    ub_prev = (h[0] + l[0]) * 0.5 + 3.0 * atr10[0]
    lb_prev = (h[0] + l[0]) * 0.5 - 3.0 * atr10[0]
    for i in range(1, n):
        hl2 = (h[i] + l[i]) * 0.5
        ub = hl2 + 3.0 * atr10[i]
        lb = hl2 - 3.0 * atr10[i]
        if ub < ub_prev or c[i - 1] > ub_prev:
            pass
        else:
            ub = ub_prev
        if lb > lb_prev or c[i - 1] < lb_prev:
            pass
        else:
            lb = lb_prev
        prev_d = st_dir[i - 1]
        if prev_d == -1 and c[i] > ub_prev:
            d_i = 1
        elif prev_d == 1 and c[i] < lb_prev:
            d_i = -1
        else:
            d_i = prev_d
        st_dir[i] = d_i
        st_line[i] = lb if d_i == 1 else ub
        ub_prev, lb_prev = ub, lb

    sd20 = _rolling_std(c, 20)
    bbu: List[Optional[float]] = [None] * n
    bbl: List[Optional[float]] = [None] * n
    bbw: List[Optional[float]] = [None] * n
    for i in range(n):
        if sma20[i] is not None and sd20[i] is not None and sma20[i] > 0:
            bbu[i] = sma20[i] + 2.0 * sd20[i]
            bbl[i] = sma20[i] - 2.0 * sd20[i]
            bbw[i] = (4.0 * sd20[i]) / sma20[i]
    bbw_min = _rolling_min_inc(bbw, 120)

    hh10_shift = _shifted_rolling_max(h, 10)
    ll10_shift = _shifted_rolling_min(l, 10)
    hh20 = _shifted_rolling_max(h, 20)
    hh55 = _shifted_rolling_max(h, 55)
    hh252 = _shifted_rolling_max(h, 252)
    ll10_inc: List[Optional[float]] = [
        min(l[i - 9 : i + 1]) if i >= 9 else None for i in range(n)
    ]
    vavg = _shifted_rolling_mean(v, 50)

    rng = [h[i] - l[i] for i in range(n)]
    nr7 = [False] * n
    for i in range(6, n):
        nr7[i] = rng[i] <= min(rng[i - 6 : i + 1])
    inside = [False] + [(h[i] < h[i - 1]) and (l[i] > l[i - 1]) for i in range(1, n)]

    nifty_map = _build_nifty_lookup(nifty_candles)
    mkt_up: List[bool] = [True] * n
    # True only when the Nifty comparison is backed by real Nifty candles.
    # When no Nifty history is available the engine used to silently default
    # the market filter to ON; callers must check mkt_known before trusting it.
    mkt_known: bool = bool(nifty_map)
    rs63: List[Optional[float]] = [None] * n
    last_known_mkt = True
    last_known_nroc: Optional[float] = None
    for i in range(n):
        day = dates[i]
        if day in nifty_map:
            last_known_mkt, last_known_nroc = nifty_map[day]
        mkt_up[i] = last_known_mkt if nifty_map else True
        if i >= 63 and c[i - 63] > 0 and last_known_nroc is not None:
            roc63 = (c[i] / c[i - 63] - 1.0) * 100.0
            rs63[i] = roc63 - last_known_nroc

    uptrend = [
        bool(
            sma200[i] is not None
            and sma50[i] is not None
            and c[i] > sma200[i]
            and sma50[i] > sma200[i]
            and ema20[i] > sma50[i]
        )
        for i in range(n)
    ]

    return {
        "n": n,
        "ts": ts,
        "dates": dates,
        "o": o,
        "h": h,
        "l": l,
        "c": c,
        "v": v,
        "atr": atr,
        "sma5": sma5,
        "sma20": sma20,
        "sma50": sma50,
        "sma200": sma200,
        "ema10": ema10,
        "ema20": ema20,
        "ema50": ema50,
        "macd": macd,
        "macds": macds,
        "rsi2": rsi2,
        "adx": adx,
        "pdi": pdi,
        "mdi": mdi,
        "st": st_dir,
        "stl": st_line,
        "bbu": bbu,
        "bbl": bbl,
        "bbw": bbw,
        "bbw_min": bbw_min,
        "hh10": hh10_shift,
        "ll10_shift": ll10_shift,
        "ll10": ll10_inc,
        "hh20": hh20,
        "hh55": hh55,
        "hh252": hh252,
        "vavg": vavg,
        "nr7": nr7,
        "inside": inside,
        "mkt_up": mkt_up,
        "mkt_known": mkt_known,
        "rs63": rs63,
        "uptrend": uptrend,
    }


def _s_vcp(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig = [False] * n
    stop: List[Optional[float]] = [None] * n
    h, l, c, v, atr = f["h"], f["l"], f["c"], f["v"], f["atr"]
    hh10, ll10s, hh252, vavg, up = f["hh10"], f["ll10_shift"], f["hh252"], f["vavg"], f["uptrend"]
    for i in range(n):
        if None in (hh10[i], ll10s[i], hh252[i], vavg[i]):
            continue
        r10 = hh10[i] - ll10s[i]
        if (
            r10 < 3.6 * atr[i]
            and c[i] >= 0.92 * hh252[i]
            and c[i] > hh10[i]
            and up[i]
            and v[i] > 1.3 * vavg[i]
        ):
            sig[i] = True
            stop[i] = ll10s[i] - 0.3 * atr[i]
    return sig, stop


def _s_breakout20(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        if f["hh20"][i] is not None and f["c"][i] > f["hh20"][i] and f["uptrend"][i]:
            sig[i] = True
            stop[i] = f["c"][i] - 2.0 * f["atr"][i]
    return sig, stop


def _s_breakout55(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        if f["hh55"][i] is not None and f["c"][i] > f["hh55"][i] and f["uptrend"][i]:
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_52wk(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        if (
            f["hh252"][i] is not None
            and f["vavg"][i] is not None
            and f["c"][i] > f["hh252"][i]
            and f["v"][i] > 1.5 * f["vavg"][i]
        ):
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_pullback20(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["l"][i] <= f["ema20"][i]
            and f["c"][i] > f["ema20"][i]
            and f["c"][i] > f["o"][i]
            and f["uptrend"][i]
        ):
            sig[i] = True
            stop[i] = min(f["l"][i], f["l"][i - 1]) - 0.5 * f["atr"][i]
    return sig, stop


def _s_pullback50(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        s50, s200 = f["sma50"][i], f["sma200"][i]
        if (
            s50 is not None
            and s200 is not None
            and f["l"][i] <= s50 * 1.01
            and f["c"][i] > s50
            and f["c"][i] > f["o"][i]
            and f["c"][i] > s200
            and s50 > s200
        ):
            sig[i] = True
            stop[i] = f["l"][i] - 0.5 * f["atr"][i]
    return sig, stop


def _s_squeeze(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["bbw"][i - 1] is not None
            and f["bbw_min"][i - 1] is not None
            and f["bbu"][i] is not None
            and f["sma200"][i] is not None
            and f["sma20"][i] is not None
            and f["bbw"][i - 1] <= f["bbw_min"][i - 1] * 1.1
            and f["c"][i] > f["bbu"][i]
            and f["c"][i] > f["sma200"][i]
        ):
            sig[i] = True
            stop[i] = f["sma20"][i] - 0.5 * f["atr"][i]
    return sig, stop


def _s_nr7(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if f["nr7"][i - 1] and f["c"][i] > f["h"][i - 1] and f["uptrend"][i]:
            sig[i] = True
            stop[i] = f["l"][i - 1] - 0.3 * f["atr"][i]
    return sig, stop


def _s_inside(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(2, n):
        if f["inside"][i - 1] and f["c"][i] > f["h"][i - 2] and f["uptrend"][i]:
            sig[i] = True
            stop[i] = f["l"][i - 1] - 0.3 * f["atr"][i]
    return sig, stop


def _s_flag(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(15, n):
        s50 = f["sma50"][i]
        if s50 is None or f["c"][i - 15] <= 0:
            continue
        pole = (f["c"][i - 5] / f["c"][i - 15] - 1.0) * 100.0
        fh = max(f["h"][i - 5 : i])
        fl = min(f["l"][i - 5 : i])
        if pole > 12.0 and (fh - fl) < 2.0 * f["atr"][i] and f["c"][i] > fh and f["c"][i] > s50:
            sig[i] = True
            stop[i] = fl - 0.3 * f["atr"][i]
    return sig, stop


def _s_pocket(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(11, n):
        s50 = f["sma50"][i]
        if s50 is None:
            continue
        down_vols = [f["v"][k] if f["c"][k] < f["c"][k - 1] else 0.0 for k in range(i - 10, i)]
        mx = max(down_vols)
        if (
            f["c"][i] > f["c"][i - 1]
            and f["v"][i] > mx
            and f["c"][i] > f["ema10"][i]
            and f["uptrend"][i]
            and f["l"][i] <= s50 * 1.05
        ):
            sig[i] = True
            stop[i] = f["c"][i] - 2.0 * f["atr"][i]
    return sig, stop


def _s_rs_leader(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["rs63"][i] is not None
            and f["ll10"][i] is not None
            and f["c"][i] > f["ema10"][i]
            and f["c"][i - 1] <= f["ema10"][i - 1]
            and f["rs63"][i] > 15.0
            and f["uptrend"][i]
        ):
            sig[i] = True
            stop[i] = f["ll10"][i] - 0.3 * f["atr"][i]
    return sig, stop


def _s_golden(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["sma50"][i] is not None
            and f["sma200"][i] is not None
            and f["sma50"][i - 1] is not None
            and f["sma200"][i - 1] is not None
            and f["sma50"][i] > f["sma200"][i]
            and f["sma50"][i - 1] <= f["sma200"][i - 1]
        ):
            sig[i] = True
            stop[i] = f["c"][i] - 3.0 * f["atr"][i]
    return sig, stop


def _s_rsi2(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        if f["sma200"][i] is not None and f["rsi2"][i] < 10.0 and f["c"][i] > f["sma200"][i]:
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_3down(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    c = f["c"]
    for i in range(3, n):
        if c[i] < c[i - 1] < c[i - 2] < c[i - 3] and f["uptrend"][i]:
            sig[i] = True
            stop[i] = c[i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_bb_low(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(n):
        if f["bbl"][i] is not None and f["sma200"][i] is not None and f["c"][i] < f["bbl"][i] and f["c"][i] > f["sma200"][i]:
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_ema_cross(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["sma50"][i] is not None
            and f["sma50"][i - 1] is not None
            and f["sma200"][i] is not None
            and f["ema20"][i] > f["sma50"][i]
            and f["ema20"][i - 1] <= f["sma50"][i - 1]
            and f["c"][i] > f["sma200"][i]
        ):
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_macd(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if f["macd"][i] > f["macds"][i] and f["macd"][i - 1] <= f["macds"][i - 1] and f["macd"][i] > 0.0 and f["uptrend"][i]:
            sig[i] = True
            stop[i] = f["c"][i] - 2.5 * f["atr"][i]
    return sig, stop


def _s_supertrend(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if f["sma200"][i] is not None and f["st"][i] > 0 and f["st"][i - 1] < 0 and f["c"][i] > f["sma200"][i]:
            sig[i] = True
            stop[i] = f["stl"][i]
    return sig, stop


def _s_adx(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if (
            f["ll10"][i] is not None
            and f["adx"][i] > 25.0
            and f["pdi"][i] > f["mdi"][i]
            and f["c"][i] > f["ema10"][i]
            and f["c"][i - 1] <= f["ema10"][i - 1]
            and f["uptrend"][i]
        ):
            sig[i] = True
            stop[i] = f["ll10"][i] - 0.3 * f["atr"][i]
    return sig, stop


def _s_engulf(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    o, l, c = f["o"], f["l"], f["c"]
    for i in range(1, n):
        engulf = c[i] > o[i] and c[i - 1] < o[i - 1] and c[i] >= o[i - 1] and o[i] <= c[i - 1]
        if engulf and l[i] <= f["ema20"][i] * 1.01 and f["uptrend"][i]:
            sig[i] = True
            stop[i] = min(l[i], l[i - 1]) - 0.3 * f["atr"][i]
    return sig, stop


def _s_hammer(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    o, h, l, c = f["o"], f["h"], f["l"], f["c"]
    for i in range(n):
        body = abs(c[i] - o[i])
        rng = max(h[i] - l[i], 1e-9)
        hammer = (min(o[i], c[i]) - l[i]) >= 2.0 * body and (h[i] - max(o[i], c[i])) <= 0.3 * rng
        near = (f["sma50"][i] is not None and l[i] <= f["sma50"][i] * 1.01) or (l[i] <= f["ema20"][i])
        if hammer and near and f["uptrend"][i]:
            sig[i] = True
            stop[i] = l[i] - 0.3 * f["atr"][i]
    return sig, stop


def _s_gap_go(f: Dict[str, Any]) -> Tuple[List[bool], List[Optional[float]]]:
    n = f["n"]
    sig, stop = [False] * n, [None] * n
    for i in range(1, n):
        if f["vavg"][i] is None or f["sma50"][i] is None or f["c"][i - 1] <= 0:
            continue
        gap_pct = (f["o"][i] / f["c"][i - 1] - 1.0) * 100.0
        if gap_pct > 3.0 and f["v"][i] > 2.5 * f["vavg"][i] and f["c"][i] > f["o"][i] and f["c"][i] > f["sma50"][i]:
            sig[i] = True
            stop[i] = f["l"][i] - 0.3 * f["atr"][i]
    return sig, stop


STRATEGIES: Dict[str, Callable[[Dict[str, Any]], Tuple[List[bool], List[Optional[float]]]]] = {
    "VCP tightening break": _s_vcp,
    "20-day breakout": _s_breakout20,
    "55-day breakout (Turtle)": _s_breakout55,
    "52-week high + volume": _s_52wk,
    "Pullback to 20 EMA": _s_pullback20,
    "Pullback to 50 SMA": _s_pullback50,
    "RSI(2) dip": _s_rsi2,
    "3 down days in uptrend": _s_3down,
    "Close under lower Bollinger": _s_bb_low,
    "Volatility squeeze break": _s_squeeze,
    "NR7 breakout": _s_nr7,
    "Inside-day breakout": _s_inside,
    "Bull flag": _s_flag,
    "EMA20/SMA50 cross": _s_ema_cross,
    "Golden cross": _s_golden,
    "MACD cross > 0": _s_macd,
    "Supertrend flip": _s_supertrend,
    "ADX trend dip-buy": _s_adx,
    "Bullish engulfing @EMA": _s_engulf,
    "Hammer @MA": _s_hammer,
    "Pocket pivot": _s_pocket,
    "Earnings-style gap & go": _s_gap_go,
    "RS leader dip-buy": _s_rs_leader,
}


def _follow_trade(
    f: Dict[str, Any],
    ie: int,
    stop: float,
    mode: str,
) -> Tuple[int, float]:
    o, h, l, c, atr = f["o"], f["h"], f["l"], f["c"], f["atr"]
    e = o[ie]
    r = e - stop
    n = f["n"]
    tgt = {"rr2_20": e + 2.0 * r, "rr3_40": e + 3.0 * r}.get(mode)
    maxd = EXIT_MAX_DAYS[mode]
    st, peak = stop, e
    for j in range(ie, min(n, ie + maxd)):
        if j > ie and o[j] <= st:
            return j, o[j]
        if l[j] <= st:
            return j, st
        if tgt is not None and h[j] >= tgt:
            return j, max(tgt, o[j]) if j > ie else tgt
        if mode == "mr5" and f["sma5"][j] is not None and c[j] > f["sma5"][j]:
            return j, c[j]
        if mode == "ema20" and c[j] < f["ema20"][j] and j > ie:
            return j, c[j]
        if mode == "trail3":
            peak = max(peak, c[j])
            if peak >= e + r:
                st = max(st, e)
            st = max(st, peak - 3.0 * atr[j])
    j = min(n - 1, ie + maxd - 1)
    return j, c[j]


def setup_state(f: Dict[str, Any]) -> Dict[str, Any]:
    """Evaluate latest bar for VCP setup state (FORMING or NONE)."""
    i = f["n"] - 1
    h, l, c, atr = f["h"], f["l"], f["c"], f["atr"]
    hh10 = max(h[i - 9 : i + 1])
    ll10 = min(l[i - 9 : i + 1])
    tight = (hh10 - ll10) < 3.6 * atr[i]
    hh252 = f["hh252"][i]
    near = bool(hh252 is not None and hh252 > 0 and c[i] >= 0.92 * hh252)
    trend = bool(f["uptrend"][i])
    from_high = round(((c[i] / hh252) - 1.0) * 100.0, 1) if (hh252 is not None and hh252 > 0) else None
    vavg = f["vavg"][i]
    rs63 = f["rs63"][i]

    base: Dict[str, Any] = {
        "close": round(c[i], 2),
        "atr_pct": round((atr[i] / c[i]) * 100.0, 2) if c[i] > 0 else None,
        "rs63": round(rs63, 1) if rs63 is not None else None,
        "from_high": from_high,
        "trend": trend,
        "tight": bool(tight),
        "near_high": near,
        "mkt_up": bool(f["mkt_up"][i]),
        "mkt_up_known": bool(f.get("mkt_known", True)),
    }
    if trend and near and tight:
        trig = hh10 + 0.05
        stop = ll10 - 0.3 * atr[i]
        r = trig - stop
        if r > 0 and trig > 0:
            return {
                **base,
                "state": "FORMING",
                "trigger": round(trig, 2),
                "stop": round(stop, 2),
                "target": round(trig + 3.0 * r, 2),
                "risk_pct": round((r / trig) * 100.0, 2),
                "dist_pct": round(((trig / c[i]) - 1.0) * 100.0, 2) if c[i] > 0 else 0.0,
                "vol_need": round(1.3 * vavg) if vavg is not None else None,
            }
    return {**base, "state": "NONE"}


def trades_for_symbol(
    symbol: str,
    daily_candles: List[Dict[str, Any]],
    nifty_candles: Optional[List[Dict[str, Any]]] = None,
    strat: Optional[str] = None,
    exit_mode: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute Swing System setup state, historical/open/signal trades, and backtest summary."""
    sym = symbol.strip().upper()
    chosen_strat = strat if strat in STRATEGIES else CANDIDATE_STRAT
    chosen_exit = (
        exit_mode
        if exit_mode in EXIT_NAMES
        else (CANDIDATE_EXIT if chosen_strat == CANDIDATE_STRAT else "trail3")
    )

    f = build_features(daily_candles, nifty_candles)
    if f is None:
        return {
            "sym": sym,
            "tf": "1d",
            "strat": chosen_strat,
            "exit": chosen_exit,
            "exit_name": EXIT_NAMES[chosen_exit],
            "candidate": chosen_strat == CANDIDATE_STRAT and chosen_exit == CANDIDATE_EXIT,
            "cost_pct": round(COST * 100.0, 3),
            "state": None,
            "trades": [],
            "days_held": [],
            "summary": {"n": 0, "win": None, "avgR": None, "totR": 0.0, "pct": 0.0},
            "strategies": list(STRATEGIES.keys()),
            "exits": EXIT_NAMES,
            "note": "Not enough daily history (need 260+ trading days) for a swing read.",
        }

    sig, stop_arr = STRATEGIES[chosen_strat](f)
    n = f["n"]
    ts = f["ts"]
    out: List[Dict[str, Any]] = []
    busy = -1

    for i in range(220, n):
        if not sig[i] or stop_arr[i] is None:
            continue
        if i <= busy:
            continue
        stop_val = float(stop_arr[i])
        if i == n - 1:
            e = f["c"][i]
            r = e - stop_val
            if r > 0:
                tgt = (
                    round(e + 3.0 * r, 2)
                    if chosen_exit == "rr3_40"
                    else round(e + 2.0 * r, 2)
                    if chosen_exit == "rr2_20"
                    else None
                )
                out.append({
                    "side": 1,
                    "t_in": int(ts[i]) + 86400,
                    "p_in": round(e, 2),
                    "stop": round(stop_val, 2),
                    "target": tgt,
                    "status": "SIGNAL",
                    "mkt_up": bool(f["mkt_up"][i]),
                    "rs63": round(f["rs63"][i], 1) if f["rs63"][i] is not None else None,
                })
            continue

        ie = i + 1
        e = f["o"][ie]
        r = e - stop_val
        if r <= 0 or e <= 0 or (r / e) > 0.25:
            continue
        j, px = _follow_trade(f, ie, stop_val, chosen_exit)
        busy = j
        maxd = EXIT_MAX_DAYS[chosen_exit]
        live = (j == n - 1) and ((j - ie + 1) < maxd) and abs(px - f["c"][j]) < 1e-9
        tgt = (
            e + 2.0 * r
            if chosen_exit == "rr2_20"
            else e + 3.0 * r
            if chosen_exit == "rr3_40"
            else None
        )
        gross = (px - e) / e
        net = gross - COST
        out.append({
            "side": 1,
            "t_in": int(ts[ie]),
            "p_in": round(e, 2),
            "stop": round(stop_val, 2),
            "target": round(tgt, 2) if tgt is not None else None,
            "t_out": int(ts[j]),
            "p_out": round(px, 2),
            "R": round((net * e) / r, 2),
            "pct": round(net * 100.0, 2),
            "days": int(j - ie + 1),
            "status": "OPEN" if live else "CLOSED",
            "mkt_up": bool(f["mkt_up"][i]),
            "rs63": round(f["rs63"][i], 1) if f["rs63"][i] is not None else None,
        })

    closed = [x for x in out if x["status"] == "CLOSED"]
    r_vals = [float(x["R"]) for x in closed]
    state: Optional[Dict[str, Any]] = setup_state(f) if chosen_strat == CANDIDATE_STRAT else None
    if state is not None and out and out[-1]["status"] in ("SIGNAL", "OPEN"):
        last = out[-1]
        state = {
            **state,
            "state": last["status"],
            "p_in": last["p_in"],
            "stop": last["stop"],
            "target": last["target"],
        }

    return {
        "sym": sym,
        "tf": "1d",
        "strat": chosen_strat,
        "exit": chosen_exit,
        "exit_name": EXIT_NAMES[chosen_exit],
        "candidate": chosen_strat == CANDIDATE_STRAT and chosen_exit == CANDIDATE_EXIT,
        "cost_pct": round(COST * 100.0, 3),
        "state": state,
        "trades": out,
        "days_held": [int(x["days"]) for x in closed],
        "summary": {
            "n": len(r_vals),
            "win": round(100.0 * sum(1 for x in r_vals if x > 0) / len(r_vals), 1) if r_vals else None,
            "avgR": round(sum(r_vals) / len(r_vals), 3) if r_vals else None,
            "totR": round(sum(r_vals), 1) if r_vals else 0.0,
            "pct": round(sum(float(x["pct"]) for x in closed), 1) if closed else 0.0,
        },
        "strategies": list(STRATEGIES.keys()),
        "exits": EXIT_NAMES,
    }
