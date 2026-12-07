"""Technical indicators for stock detail charts: 20/50/200-day SMAs, S/R zones, and summary metrics."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

IST = timezone(timedelta(hours=5, minutes=30))
MA_PERIODS = (20, 50, 200)


def normalize_daily_candles(candles: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Sort daily candles ascending and deduplicate by IST trading date."""
    by_day: Dict[str, Dict[str, Any]] = {}
    for bar in sorted(candles, key=lambda item: int(item["time"])):
        ts = int(bar["time"])
        day_key = datetime.fromtimestamp(ts, tz=IST).strftime("%Y-%m-%d")
        by_day[day_key] = {
            "time": ts,
            "open": round(float(bar["open"]), 2),
            "high": round(float(bar["high"]), 2),
            "low": round(float(bar["low"]), 2),
            "close": round(float(bar["close"]), 2),
            "volume": int(bar.get("volume") or 0),
        }
    return [by_day[key] for key in sorted(by_day.keys())]


def compute_sma(
    candles: List[Dict[str, Any]],
    period: int,
    display_start: int = 0,
) -> List[Dict[str, Any]]:
    """Compute a Simple Moving Average series aligned to daily candles."""
    if period <= 0 or len(candles) < period:
        return []

    points: List[Dict[str, Any]] = []
    window_sum = 0.0
    for idx, bar in enumerate(candles):
        close = float(bar["close"])
        window_sum += close
        if idx >= period:
            window_sum -= float(candles[idx - period]["close"])
        if idx >= period - 1 and idx >= display_start:
            points.append({
                "time": int(bar["time"]),
                "value": round(window_sum / period, 2),
            })
    return points


def compute_moving_averages(
    daily_candles: List[Dict[str, Any]],
    display_count: int = 252,
) -> Dict[str, Any]:
    """Compute 20-day, 50-day, and 200-day SMAs over daily candles."""
    ordered = normalize_daily_candles(daily_candles)
    display_start = max(0, len(ordered) - display_count)

    ma20 = compute_sma(ordered, 20, display_start)
    ma50 = compute_sma(ordered, 50, display_start)
    ma200 = compute_sma(ordered, 200, display_start)

    return {
        "ma20": ma20,
        "ma50": ma50,
        "ma200": ma200,
        "latest": {
            "ma20": ma20[-1]["value"] if ma20 else None,
            "ma50": ma50[-1]["value"] if ma50 else None,
            "ma200": ma200[-1]["value"] if ma200 else None,
        },
    }


def _compute_atr(candles: List[Dict[str, Any]], period: int = 14) -> float:
    if len(candles) < 2:
        return 0.0
    true_ranges: List[float] = []
    for idx in range(1, len(candles)):
        cur = candles[idx]
        prev_close = float(candles[idx - 1]["close"])
        high = float(cur["high"])
        low = float(cur["low"])
        tr = max(high - low, abs(high - prev_close), abs(low - prev_close))
        true_ranges.append(tr)
    recent = true_ranges[-period:]
    return sum(recent) / len(recent) if recent else 0.0


def _find_pivots(candles: List[Dict[str, Any]], window: int, mode: str) -> List[int]:
    pivots: List[int] = []
    n = len(candles)
    if n < window * 2 + 1:
        return pivots
    is_low = mode == "low"
    field = "low" if is_low else "high"
    for idx in range(window, n - max(2, window)):
        val_i = float(candles[idx][field])
        left_vals = [float(bar[field]) for bar in candles[idx - window : idx]]
        right_vals = [float(bar[field]) for bar in candles[idx + 1 : idx + window + 1]]
        if is_low:
            is_ext = val_i <= min(left_vals) and val_i <= min(right_vals) and max(left_vals) > val_i and max(right_vals) > val_i
        else:
            is_ext = val_i >= max(left_vals) and val_i >= max(right_vals) and min(left_vals) < val_i and min(right_vals) < val_i
        if is_ext:
            if pivots and idx - pivots[-1] <= 3 and abs(val_i - float(candles[pivots[-1]][field])) < 1e-6:
                continue
            pivots.append(idx)
    return pivots


def _select_non_overlapping_zones(
    scored_zones: List[Dict[str, Any]],
    cluster_tol: float,
    max_zones: int,
) -> List[Dict[str, Any]]:
    selected: List[Dict[str, Any]] = []
    for zone in sorted(scored_zones, key=lambda item: item["score"], reverse=True):
        overlaps = any(
            not (zone["high"] + cluster_tol * 0.5 < picked["low"] or zone["low"] - cluster_tol * 0.5 > picked["high"])
            for picked in selected
        )
        if overlaps:
            continue
        selected.append(zone)
        if len(selected) >= max_zones:
            break
    return selected


def _compute_zones(
    daily_candles: List[Dict[str, Any]],
    mode: str,
    lookback: int,
    max_zones: int,
) -> List[Dict[str, Any]]:
    ordered = normalize_daily_candles(daily_candles)
    candles = ordered[-lookback:] if len(ordered) > lookback else ordered
    n = len(candles)
    if n < 10:
        return []

    current_price = float(candles[-1]["close"])
    if current_price <= 0:
        return []

    is_support = mode == "support"
    pivot_mode = "low" if is_support else "high"
    prefix = "S" if is_support else "R"

    atr14 = _compute_atr(candles, period=14)
    pct_tol = current_price * 0.015
    atr_tol = atr14 * 0.85 if atr14 > 0 else pct_tol
    cluster_tol = max(current_price * 0.008, min(current_price * 0.025, (pct_tol + atr_tol) / 2.0))

    pivot_indices = _find_pivots(candles, window=5, mode=pivot_mode)
    if len(pivot_indices) < 4:
        extra = _find_pivots(candles, window=3, mode=pivot_mode)
        pivot_indices = sorted(set(pivot_indices + extra))

    candidates: List[Dict[str, Any]] = []
    for idx in pivot_indices:
        bar = candles[idx]
        future_bars = candles[idx + 1 : min(n, idx + 16)]
        if is_support:
            anchor_val = float(bar["low"])
            if anchor_val > current_price * 1.015:
                continue
            body_edge = min(float(bar["open"]), float(bar["close"]))
            band_other = max(min(body_edge, anchor_val + cluster_tol * 0.65), anchor_val)
            max_after = max((float(b["high"]) for b in future_bars), default=anchor_val)
            reaction_pct = (max_after - anchor_val) / max(anchor_val, 0.01)
            candidates.append({
                "idx": idx,
                "anchor": anchor_val,
                "other": band_other,
                "reaction_pct": reaction_pct,
            })
        else:
            anchor_val = float(bar["high"])
            if anchor_val < current_price * 0.985:
                continue
            body_edge = max(float(bar["open"]), float(bar["close"]))
            band_other = min(max(body_edge, anchor_val - cluster_tol * 0.65), anchor_val)
            min_after = min((float(b["low"]) for b in future_bars), default=anchor_val)
            reaction_pct = (anchor_val - min_after) / max(anchor_val, 0.01)
            candidates.append({
                "idx": idx,
                "anchor": anchor_val,
                "other": band_other,
                "reaction_pct": reaction_pct,
            })

    if not candidates:
        if is_support:
            min_idx = min(range(max(1, n - 1)), key=lambda i: float(candles[i]["low"]))
            low_val = float(candles[min_idx]["low"])
            if low_val <= current_price * 1.015:
                body_low = min(float(candles[min_idx]["open"]), float(candles[min_idx]["close"]))
                band_high = min(
                    max(body_low, low_val + current_price * 0.005),
                    low_val + current_price * 0.018,
                )
                return [{"label": "S1", "low": round(low_val, 2), "high": round(band_high, 2), "strength": 1}]
        else:
            max_idx = max(range(max(1, n - 1)), key=lambda i: float(candles[i]["high"]))
            high_val = float(candles[max_idx]["high"])
            if high_val >= current_price * 0.985:
                body_high = max(float(candles[max_idx]["open"]), float(candles[max_idx]["close"]))
                band_low = max(
                    min(body_high, high_val - current_price * 0.005),
                    high_val - current_price * 0.018,
                )
                return [{"label": "R1", "low": round(band_low, 2), "high": round(high_val, 2), "strength": 1}]
        return []

    candidates.sort(key=lambda item: item["anchor"])

    clusters: List[List[Dict[str, Any]]] = []
    for cand in candidates:
        if not clusters:
            clusters.append([cand])
            continue
        cluster_mean = sum(item["anchor"] for item in clusters[-1]) / len(clusters[-1])
        if cand["anchor"] - cluster_mean <= cluster_tol:
            clusters[-1].append(cand)
        else:
            clusters.append([cand])

    min_band = current_price * 0.004
    max_band = current_price * 0.024

    scored_zones: List[Dict[str, Any]] = []
    for cluster in clusters:
        if is_support:
            zone_low = min(item["anchor"] for item in cluster)
            raw_high = max(item["other"] for item in cluster)
            zone_high = min(max(raw_high, zone_low + min_band), zone_low + max_band)
            if zone_low < current_price:
                zone_high = min(zone_high, current_price * 1.01)
                zone_high = max(zone_high, zone_low + min_band * 0.5)
        else:
            zone_high = max(item["anchor"] for item in cluster)
            raw_low = min(item["other"] for item in cluster)
            zone_low = max(min(raw_low, zone_high - min_band), zone_high - max_band)
            if zone_high > current_price:
                zone_low = max(zone_low, current_price * 0.99)
                zone_low = min(zone_low, zone_high - min_band * 0.5)

        touches = 0
        last_touch_idx = -10
        for idx, bar in enumerate(candles):
            if idx - last_touch_idx < 5:
                continue
            bar_close = float(bar["close"])
            if is_support:
                touched = float(bar["low"]) <= zone_high * 1.003 and bar_close >= zone_low * 0.992
            else:
                touched = float(bar["high"]) >= zone_low * 0.997 and bar_close <= zone_high * 1.008
            if touched:
                touches += 1
                last_touch_idx = idx

        touches = max(touches, len(cluster))
        max_reaction = max(item["reaction_pct"] for item in cluster)
        latest_idx = max(item["idx"] for item in cluster)
        recency_bonus = (latest_idx / max(n - 1, 1)) * 0.8
        mid = (zone_low + zone_high) / 2.0
        distance_penalty = abs(current_price - mid) / current_price * 1.5

        score = touches * 2.0 + min(max_reaction * 10.0, 2.0) + recency_bonus - distance_penalty
        scored_zones.append({
            "low": round(zone_low, 2),
            "high": round(zone_high, 2),
            "strength": touches,
            "score": score,
            "mid": mid,
        })

    selected = _select_non_overlapping_zones(scored_zones, cluster_tol, max_zones)
    selected.sort(key=lambda item: item["mid"], reverse=is_support)
    return [
        {
            "label": f"{prefix}{idx}",
            "low": zone["low"],
            "high": zone["high"],
            "strength": zone["strength"],
        }
        for idx, zone in enumerate(selected, start=1)
    ]


def compute_support_zones(
    daily_candles: List[Dict[str, Any]],
    lookback: int = 252,
    max_zones: int = 3,
) -> List[Dict[str, Any]]:
    """Detect horizontal support zones by clustering daily swing-low demand areas."""
    return _compute_zones(daily_candles, mode="support", lookback=lookback, max_zones=max_zones)


def compute_resistance_zones(
    daily_candles: List[Dict[str, Any]],
    lookback: int = 252,
    max_zones: int = 2,
) -> List[Dict[str, Any]]:
    """Detect horizontal resistance zones by clustering daily swing-high supply areas."""
    return _compute_zones(daily_candles, mode="resistance", lookback=lookback, max_zones=max_zones)


def _compute_rsi_series(candles: List[Dict[str, Any]], period: int = 14) -> List[Optional[float]]:
    """Compute Wilder's RSI series aligned 1:1 with candles (None for warmup bars)."""
    n = len(candles)
    series: List[Optional[float]] = [None] * n
    if n <= period:
        return series

    gains: List[float] = []
    losses: List[float] = []
    for idx in range(1, n):
        delta = float(candles[idx]["close"]) - float(candles[idx - 1]["close"])
        gains.append(max(delta, 0.0))
        losses.append(max(-delta, 0.0))

    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period

    def _to_rsi(ag: float, al: float) -> float:
        if al == 0.0:
            return 100.0 if ag > 0.0 else 50.0
        rs = ag / al
        return 100.0 - (100.0 / (1.0 + rs))

    series[period] = round(_to_rsi(avg_gain, avg_loss), 2)
    for idx in range(period + 1, n):
        avg_gain = (avg_gain * (period - 1) + gains[idx - 1]) / period
        avg_loss = (avg_loss * (period - 1) + losses[idx - 1]) / period
        series[idx] = round(_to_rsi(avg_gain, avg_loss), 2)
    return series


def _detect_rsi_divergence(
    candles: List[Dict[str, Any]],
    rsi_series: List[Optional[float]],
    lookback: int = 60,
) -> str:
    """Detect recent bullish or bearish RSI divergence over swing pivots."""
    n = len(candles)
    if n < 20:
        return "NONE"
    start = max(0, n - lookback)
    sub_candles = candles[start:]
    sub_rsi = rsi_series[start:]
    sub_n = len(sub_candles)

    low_pivots = _find_pivots(sub_candles, window=3, mode="low")
    high_pivots = _find_pivots(sub_candles, window=3, mode="high")

    bull_idx = -1
    if len(low_pivots) >= 2:
        i1, i2 = low_pivots[-2], low_pivots[-1]
        r1, r2 = sub_rsi[i1], sub_rsi[i2]
        p1, p2 = float(sub_candles[i1]["low"]), float(sub_candles[i2]["low"])
        if r1 is not None and r2 is not None and i2 >= sub_n - 18:
            if p2 < p1 * 0.995 and r2 > r1 + 2.0 and r1 < 45.0:
                bull_idx = i2

    bear_idx = -1
    if len(high_pivots) >= 2:
        i1, i2 = high_pivots[-2], high_pivots[-1]
        r1, r2 = sub_rsi[i1], sub_rsi[i2]
        p1, p2 = float(sub_candles[i1]["high"]), float(sub_candles[i2]["high"])
        if r1 is not None and r2 is not None and i2 >= sub_n - 18:
            if p2 > p1 * 1.005 and r2 < r1 - 2.0 and r1 > 55.0:
                bear_idx = i2

    if bull_idx > bear_idx:
        return "BULLISH"
    if bear_idx > bull_idx:
        return "BEARISH"
    return "NONE"


def _compute_cross_metrics(
    ma50_pts: List[Dict[str, Any]],
    ma200_pts: List[Dict[str, Any]],
) -> tuple[str, Optional[int], Optional[float]]:
    if not ma50_pts or not ma200_pts:
        return "NEUTRAL", None, None

    ma50_by_time = {pt["time"]: pt["value"] for pt in ma50_pts}
    paired: List[tuple[float, float]] = []
    for pt in ma200_pts:
        v50 = ma50_by_time.get(pt["time"])
        if v50 is not None:
            paired.append((v50, pt["value"]))

    if not paired:
        return "NEUTRAL", None, None

    latest_50, latest_200 = paired[-1]
    spread_pct = round(((latest_50 - latest_200) / latest_200) * 100.0, 2) if latest_200 > 0 else None
    if latest_50 > latest_200:
        state = "GOLDEN_CROSS"
    elif latest_50 < latest_200:
        state = "DEATH_CROSS"
    else:
        state = "NEUTRAL"

    sessions_since: Optional[int] = None
    latest_sign = 1 if latest_50 > latest_200 else (-1 if latest_50 < latest_200 else 0)
    if latest_sign != 0:
        for offset in range(1, len(paired)):
            prev_50, prev_200 = paired[-1 - offset]
            prev_sign = 1 if prev_50 > prev_200 else (-1 if prev_50 < prev_200 else 0)
            if prev_sign != 0 and prev_sign != latest_sign:
                sessions_since = offset - 1
                break

    return state, sessions_since, spread_pct


def _period_return_pct(candles: List[Dict[str, Any]], lookback: int) -> Optional[float]:
    if len(candles) <= lookback:
        return None
    base_close = float(candles[-(lookback + 1)]["close"])
    end_close = float(candles[-1]["close"])
    if base_close <= 0:
        return None
    return ((end_close / base_close) - 1.0) * 100.0


def _resolve_latest_price_and_volume(
    ordered: List[Dict[str, Any]],
    intraday_candles: Optional[List[Dict[str, Any]]],
    current_price: Optional[float],
) -> tuple[float, int]:
    latest_daily = ordered[-1]
    price = float(current_price) if (current_price is not None and current_price > 0) else 0.0
    today_vol = int(latest_daily.get("volume") or 0)

    if intraday_candles:
        valid_intra = [b for b in intraday_candles if b.get("close") is not None and b.get("time") is not None]
        if valid_intra:
            if price <= 0:
                price = float(valid_intra[-1]["close"])
            latest_daily_date = datetime.fromtimestamp(int(latest_daily["time"]), tz=IST).date()
            last_intra_date = datetime.fromtimestamp(int(valid_intra[-1]["time"]), tz=IST).date()
            intra_vol = sum(int(b.get("volume") or 0) for b in valid_intra)
            if last_intra_date > latest_daily_date and intra_vol > 0:
                today_vol = intra_vol
            elif last_intra_date == latest_daily_date and intra_vol > today_vol:
                today_vol = intra_vol

    if price <= 0:
        price = float(latest_daily["close"])
    return price, today_vol


def compute_technical_summary(
    daily_candles: List[Dict[str, Any]],
    nifty_daily_candles: Optional[List[Dict[str, Any]]] = None,
    intraday_candles: Optional[List[Dict[str, Any]]] = None,
    current_price: Optional[float] = None,
) -> Dict[str, Any]:
    """Compute quantitative technical, momentum, money-flow, and R:R summary."""
    ordered = normalize_daily_candles(daily_candles)
    if not ordered:
        return {
            "atr14": None,
            "atr_pct": None,
            "rsi14": None,
            "rsi_divergence": "NONE",
            "rvol": None,
            "avg_vol_20": None,
            "up_down_vol_20": None,
            "cmf20": None,
            "ma20": None,
            "ma50": None,
            "ma200": None,
            "ma_alignment": "MIXED",
            "slope_200_pct": None,
            "ma_spread_pct": None,
            "cross_state": "NEUTRAL",
            "sessions_since_cross": None,
            "dist_200_pct": None,
            "rs_60d": None,
            "rs_20d": None,
            "drawdown_52w_pct": None,
            "range_pos_52w_pct": None,
            "risk_reward": None,
        }

    price, today_vol = _resolve_latest_price_and_volume(ordered, intraday_candles, current_price)

    atr14_raw = _compute_atr(ordered, period=14)
    atr14 = round(atr14_raw, 2) if len(ordered) >= 2 else None
    atr_pct = round((atr14_raw / price) * 100.0, 2) if (atr14 is not None and price > 0) else None

    rsi_series = _compute_rsi_series(ordered, period=14)
    rsi14 = rsi_series[-1]
    rsi_divergence = _detect_rsi_divergence(ordered, rsi_series, lookback=60)

    vol_baseline_bars = ordered[-21:-1] if len(ordered) >= 21 else ordered[-20:]
    avg_vol_20 = (
        int(round(sum(int(b.get("volume") or 0) for b in vol_baseline_bars) / len(vol_baseline_bars)))
        if vol_baseline_bars
        else None
    )
    rvol = round(today_vol / avg_vol_20, 2) if (avg_vol_20 and avg_vol_20 > 0) else None

    tail_20 = ordered[-20:]
    up_vol = 0
    down_vol = 0
    cmf_num = 0.0
    cmf_den = 0.0
    start_idx_20 = len(ordered) - len(tail_20)
    for offset, bar in enumerate(tail_20):
        abs_idx = start_idx_20 + offset
        vol = int(bar.get("volume") or 0)
        prev_c = float(ordered[abs_idx - 1]["close"]) if abs_idx > 0 else float(bar["open"])
        close_v = float(bar["close"])
        if close_v > prev_c:
            up_vol += vol
        elif close_v < prev_c:
            down_vol += vol

        high_v = float(bar["high"])
        low_v = float(bar["low"])
        span = high_v - low_v
        mfm = ((close_v - low_v) - (high_v - close_v)) / span if span > 0 else 0.0
        cmf_num += mfm * vol
        cmf_den += vol

    if down_vol > 0:
        up_down_vol_20: Optional[float] = round(up_vol / down_vol, 2)
    elif up_vol > 0:
        up_down_vol_20 = 10.0
    else:
        up_down_vol_20 = None

    cmf20 = round(cmf_num / cmf_den, 4) if cmf_den > 0 else None

    ma20_pts = compute_sma(ordered, 20, display_start=0)
    ma50_pts = compute_sma(ordered, 50, display_start=0)
    ma200_pts = compute_sma(ordered, 200, display_start=0)
    ma20 = ma20_pts[-1]["value"] if ma20_pts else None
    ma50 = ma50_pts[-1]["value"] if ma50_pts else None
    ma200 = ma200_pts[-1]["value"] if ma200_pts else None

    slope_200_pct: Optional[float] = None
    if len(ma200_pts) >= 21 and ma200_pts[-21]["value"] > 0:
        slope_200_pct = round(((ma200 - ma200_pts[-21]["value"]) / ma200_pts[-21]["value"]) * 100.0, 2)

    cross_state, sessions_since_cross, ma_spread_pct = _compute_cross_metrics(ma50_pts, ma200_pts)
    dist_200_pct = round(((price - ma200) / ma200) * 100.0, 2) if (ma200 and ma200 > 0) else None

    if ma20 is not None and ma50 is not None and ma200 is not None:
        if (price > ma20 > ma50 > ma200) or (price > ma50 > ma200 and (slope_200_pct is None or slope_200_pct >= 0.0)):
            ma_alignment = "BULLISH_STACK"
        elif (price < ma20 < ma50 < ma200) or (price < ma50 < ma200 and slope_200_pct is not None and slope_200_pct < -0.5):
            ma_alignment = "BEARISH_STACK"
        elif ma50 > ma200 and price >= ma200 * 0.98 and (price <= ma20 or price <= ma50):
            ma_alignment = "PULLBACK_UPTREND"
        else:
            ma_alignment = "MIXED"
    else:
        ma_alignment = "MIXED"

    rs_60d: Optional[float] = None
    rs_20d: Optional[float] = None
    if nifty_daily_candles:
        nifty_ordered = normalize_daily_candles(nifty_daily_candles)
        s60 = _period_return_pct(ordered, 60)
        n60 = _period_return_pct(nifty_ordered, 60)
        if s60 is not None and n60 is not None:
            rs_60d = round(s60 - n60, 2)
        s20 = _period_return_pct(ordered, 20)
        n20 = _period_return_pct(nifty_ordered, 20)
        if s20 is not None and n20 is not None:
            rs_20d = round(s20 - n20, 2)

    candles_52w = ordered[-252:]
    w52_high = max(max(float(b["high"]) for b in candles_52w), price)
    w52_low = min(min(float(b["low"]) for b in candles_52w), price)
    drawdown_52w_pct = round(((price - w52_high) / w52_high) * 100.0, 2) if w52_high > 0 else 0.0
    span_52w = w52_high - w52_low
    range_pos_52w_pct = round(((price - w52_low) / span_52w) * 100.0, 2) if span_52w > 0 else 50.0

    supports = compute_support_zones(ordered, lookback=252, max_zones=3)
    resistances = compute_resistance_zones(ordered, lookback=252, max_zones=2)

    target: Optional[float] = None
    for rz in resistances:
        if rz["high"] > price * 1.005:
            target = rz["high"]
            break
    if target is None:
        if w52_high > price * 1.01:
            target = w52_high
        elif atr14_raw > 0:
            target = price + 3.0 * atr14_raw

    atr_pad = atr14_raw if atr14_raw > 0 else price * 0.02
    stop: Optional[float] = None
    for sz in supports:
        if sz["low"] < price:
            candidate_stop = sz["low"] - 0.5 * atr_pad
            stop = max(candidate_stop, price - 2.5 * atr_pad)
            break
    if stop is None and price > 0:
        stop = price - 2.0 * atr_pad

    risk_reward: Optional[float] = None
    if target is not None and stop is not None and price > stop:
        reward = target - price
        risk = price - stop
        risk_reward = round(max(0.0, reward) / risk, 2)

    return {
        "atr14": atr14,
        "atr_pct": atr_pct,
        "rsi14": rsi14,
        "rsi_divergence": rsi_divergence,
        "rvol": rvol,
        "avg_vol_20": avg_vol_20,
        "up_down_vol_20": up_down_vol_20,
        "cmf20": cmf20,
        "ma20": ma20,
        "ma50": ma50,
        "ma200": ma200,
        "ma_alignment": ma_alignment,
        "slope_200_pct": slope_200_pct,
        "ma_spread_pct": ma_spread_pct,
        "cross_state": cross_state,
        "sessions_since_cross": sessions_since_cross,
        "dist_200_pct": dist_200_pct,
        "rs_60d": rs_60d,
        "rs_20d": rs_20d,
        "drawdown_52w_pct": drawdown_52w_pct,
        "range_pos_52w_pct": range_pos_52w_pct,
        "risk_reward": risk_reward,
    }


def compute_smc_snapshot(
    active_candles: List[Dict[str, Any]],
    daily_candles: List[Dict[str, Any]],
    intraday_candles: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Compute lightweight Smart Money Concepts (OB, FVG, BOS/CHoCH, PDH/PDL, OR, VWAP, Buyers %)."""
    ordered = sorted(
        [b for b in active_candles if b.get("time") is not None],
        key=lambda b: int(b["time"]),
    )
    daily = normalize_daily_candles(daily_candles) if daily_candles else []

    pdh: Optional[float] = None
    pdl: Optional[float] = None
    if len(daily) >= 2:
        prev_day = daily[-2]
        pdh = round(float(prev_day["high"]), 2)
        pdl = round(float(prev_day["low"]), 2)

    or_hi: Optional[float] = None
    or_lo: Optional[float] = None
    swept: List[str] = []
    vwap_series: List[Dict[str, Any]] = []
    vwap_latest: Optional[float] = None
    buyers_pct: Optional[float] = None

    day_bars = intraday_candles if intraday_candles else []
    if day_bars:
        day_sorted = sorted(day_bars, key=lambda b: int(b["time"]))
        first_bars = day_sorted[: min(3, len(day_sorted))]
        or_hi = round(max(float(b["high"]) for b in first_bars), 2)
        or_lo = round(min(float(b["low"]) for b in first_bars), 2)

        cum_pv = 0.0
        cum_v = 0.0
        up_vol = 0.0
        tot_vol = 0.0
        for b in day_sorted:
            hi = float(b["high"])
            lo = float(b["low"])
            cl = float(b["close"])
            op = float(b["open"])
            vol = max(float(b.get("volume") or 0.0), 0.0)
            tp = (hi + lo + cl) / 3.0
            if vol > 0:
                cum_pv += tp * vol
                cum_v += vol
                tot_vol += vol
                if cl >= op:
                    up_vol += vol
            if cum_v > 0:
                vwap_val = round(cum_pv / cum_v, 2)
                vwap_series.append({"time": int(b["time"]), "value": vwap_val})
        if vwap_series:
            vwap_latest = vwap_series[-1]["value"]
        if tot_vol > 0:
            buyers_pct = round((up_vol / tot_vol) * 100.0, 1)

        day_hi = max(float(b["high"]) for b in day_sorted)
        day_lo = min(float(b["low"]) for b in day_sorted)
        if pdh is not None and day_hi >= pdh:
            swept.append("PDH")
        if pdl is not None and day_lo <= pdl:
            swept.append("PDL")
    elif daily:
        last_d = daily[-1]
        if pdh is not None and float(last_d["high"]) >= pdh:
            swept.append("PDH")
        if pdl is not None and float(last_d["low"]) <= pdl:
            swept.append("PDL")

    order_blocks: List[Dict[str, Any]] = []
    fvgs: List[Dict[str, Any]] = []
    structure_events: List[Dict[str, Any]] = []

    if len(ordered) >= 15:
        cur_price = float(ordered[-1]["close"])
        atr_val = max(_compute_atr(ordered[-30:], 14), cur_price * 0.005)
        recent = ordered[-90:]

        # Fair Value Gaps (3-bar imbalance)
        for i in range(2, len(recent)):
            b0, b1, b2 = recent[i - 2], recent[i - 1], recent[i]
            h0, l0 = float(b0["high"]), float(b0["low"])
            h2, l2 = float(b2["high"]), float(b2["low"])
            if l2 > h0 and (l2 - h0) >= 0.15 * atr_val:
                filled = any(float(x["low"]) <= h0 for x in recent[i + 1 :])
                if not filled:
                    mid = (l2 + h0) * 0.5
                    dist_pct = round(((mid / cur_price) - 1.0) * 100.0, 2) if cur_price > 0 else 0.0
                    fvgs.append({
                        "dir": 1,
                        "time": int(b1["time"]),
                        "lo": round(h0, 2),
                        "hi": round(l2, 2),
                        "status": "open",
                        "dist_pct": dist_pct,
                    })
            elif h2 < l0 and (l0 - h2) >= 0.15 * atr_val:
                filled = any(float(x["high"]) >= l0 for x in recent[i + 1 :])
                if not filled:
                    mid = (l0 + h2) * 0.5
                    dist_pct = round(((mid / cur_price) - 1.0) * 100.0, 2) if cur_price > 0 else 0.0
                    fvgs.append({
                        "dir": -1,
                        "time": int(b1["time"]),
                        "lo": round(h2, 2),
                        "hi": round(l0, 2),
                        "status": "open",
                        "dist_pct": dist_pct,
                    })

        # Order Blocks (opposite candle right before impulse > 1.2*ATR)
        for i in range(1, len(recent) - 1):
            prev_b, imp_b = recent[i - 1], recent[i]
            p_o, p_c = float(prev_b["open"]), float(prev_b["close"])
            p_h, p_l = float(prev_b["high"]), float(prev_b["low"])
            imp_body = float(imp_b["close"]) - float(imp_b["open"])
            if p_c < p_o and imp_body >= 1.15 * atr_val and float(imp_b["close"]) > p_h:
                broken = any(float(x["close"]) < p_l for x in recent[i + 1 :])
                if not broken:
                    tested = any(float(x["low"]) <= p_h for x in recent[i + 1 :])
                    mid = (p_h + p_l) * 0.5
                    order_blocks.append({
                        "dir": 1,
                        "time": int(prev_b["time"]),
                        "lo": round(p_l, 2),
                        "hi": round(p_h, 2),
                        "tested": tested,
                        "dist_pct": round(((mid / cur_price) - 1.0) * 100.0, 2) if cur_price > 0 else 0.0,
                    })
            elif p_c > p_o and (-imp_body) >= 1.15 * atr_val and float(imp_b["close"]) < p_l:
                broken = any(float(x["close"]) > p_h for x in recent[i + 1 :])
                if not broken:
                    tested = any(float(x["high"]) >= p_l for x in recent[i + 1 :])
                    mid = (p_h + p_l) * 0.5
                    order_blocks.append({
                        "dir": -1,
                        "time": int(prev_b["time"]),
                        "lo": round(p_l, 2),
                        "hi": round(p_h, 2),
                        "tested": tested,
                        "dist_pct": round(((mid / cur_price) - 1.0) * 100.0, 2) if cur_price > 0 else 0.0,
                    })

        # Swing BOS / CHoCH structure breaks
        swing_hi = max(float(b["high"]) for b in recent[:10])
        swing_lo = min(float(b["low"]) for b in recent[:10])
        trend_dir = 0
        for i in range(10, len(recent)):
            bar = recent[i]
            cl = float(bar["close"])
            if cl > swing_hi:
                ev_type = "CHoCH" if trend_dir == -1 else "BOS"
                trend_dir = 1
                structure_events.append({
                    "time": int(bar["time"]),
                    "type": ev_type,
                    "dir": "bull",
                    "level": round(swing_hi, 2),
                })
                swing_hi = float(bar["high"])
                swing_lo = min(float(b["low"]) for b in recent[max(0, i - 6) : i + 1])
            elif cl < swing_lo:
                ev_type = "CHoCH" if trend_dir == 1 else "BOS"
                trend_dir = -1
                structure_events.append({
                    "time": int(bar["time"]),
                    "type": ev_type,
                    "dir": "bear",
                    "level": round(swing_lo, 2),
                })
                swing_lo = float(bar["low"])
                swing_hi = max(float(b["high"]) for b in recent[max(0, i - 6) : i + 1])

    order_blocks.sort(key=lambda z: abs(z["dist_pct"]))
    fvgs.sort(key=lambda z: abs(z["dist_pct"]))

    return {
        "order_blocks": order_blocks[:4],
        "fvgs": fvgs[:4],
        "structure_events": structure_events[-8:],
        "last_structure": structure_events[-1] if structure_events else None,
        "liquidity": {
            "pdh": pdh,
            "pdl": pdl,
            "or_hi": or_hi,
            "or_lo": or_lo,
            "swept": swept,
        },
        "vwap_series": vwap_series,
        "vwap_latest": vwap_latest,
        "buyers_pct": buyers_pct,
    }
