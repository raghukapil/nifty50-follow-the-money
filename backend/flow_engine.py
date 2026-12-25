"""Deterministic Nifty 50 money-flow scoring and sector aggregation engine."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).parent
SECTORS_PATH = BASE_DIR / "nifty50_sectors.json"
BANKNIFTY_SECTORS_PATH = BASE_DIR / "banknifty_sectors.json"
INDICES_CONFIG_PATH = BASE_DIR / "indices_config.json"

SECTOR_MAP: Dict[str, str] = json.loads(SECTORS_PATH.read_text(encoding="utf-8"))
BANKNIFTY_SECTOR_MAP: Dict[str, str] = json.loads(BANKNIFTY_SECTORS_PATH.read_text(encoding="utf-8"))


def load_indices_config() -> List[Dict[str, Any]]:
    raw_cfg: List[Dict[str, Any]] = json.loads(INDICES_CONFIG_PATH.read_text(encoding="utf-8"))
    resolved: List[Dict[str, Any]] = []
    for entry in raw_cfg:
        sectors = entry.get("sectors")
        if sectors is None and entry.get("sectors_file"):
            sectors = json.loads((BASE_DIR / entry["sectors_file"]).read_text(encoding="utf-8"))
        resolved.append({**entry, "sectors": sectors or {}})
    return resolved


INDICES_CONFIG: List[Dict[str, Any]] = load_indices_config()

_INDUSTRY_KEYWORDS: Tuple[Tuple[Tuple[str, ...], str], ...] = (
    (("DEFENCE", "DEFENSE", "AEROSPACE"), "DEFENCE"),
    (("BANK",), "BANK"),
    (("FINANC", "INSURANCE", "NBFC", "CAPITAL MARKET", "BROK", "EXCHANGE", "ASSET MANAGEMENT", "HOLDING"), "FINANCIALS"),
    (("PHARMA", "HEALTH", "HOSPITAL", "DIAGNOSTIC", "MEDICAL", "BIOTECH"), "PHARMA"),
    (("INFORMATION TECHNOLOGY", "IT -", "SOFTWARE", "COMPUTERS", "INTERNET", "E-COMMERCE", "TECH"), "IT"),
    (("AUTO", "VEHICLE", "TRACTOR", "TYRE", "TIRE", "TWO WHEELER", "PASSENGER"), "AUTO"),
    (("TELECOM",), "TELECOM"),
    (("REALTY", "REAL ESTATE", "RESIDENTIAL", "COMMERCIAL PROJECT"), "REALTY"),
    (("CHEMICAL", "FERTILIZER", "FERTILISER", "AGROCHEM", "PESTICIDE"), "CHEMICALS"),
    (("OIL", "GAS", "PETROL", "ENERGY", "POWER", "COAL", "UTILITIES", "RENEWABLE", "FUEL"), "ENERGY"),
    (("METAL", "STEEL", "ALUMINIUM", "ALUMINUM", "COPPER", "ZINC", "MINING", "IRON"), "METALS"),
    (("CAPITAL GOODS", "ELECTRICAL EQUIPMENT", "HEAVY ELECTRICAL", "MACHINERY", "INDUSTRIAL", "ENGINEERING"), "CAPITAL GOODS"),
    (("CONSTRUCTION", "INFRA", "CEMENT", "PORTS", "PORT ", "LOGISTICS", "TRANSPORT", "RAILWAY", "AIRPORT", "SHIPPING"), "INFRA"),
    (("FMCG", "CONSUMER", "FOOD", "BEVERAGE", "PERSONAL", "HOUSEHOLD", "RETAIL", "TEXTILE", "APPAREL", "HOTEL", "LEISURE", "MEDIA", "JEWELLERY", "JEWELRY", "PAINT", "FOOTWEAR"), "CONSUMER"),
)


def _normalize_industry(industry: Any) -> Optional[str]:
    """Map an NSE meta.industry string to a concise uppercase sector label."""
    if not isinstance(industry, str):
        return None
    cleaned = " ".join(industry.strip().upper().split())
    if not cleaned or cleaned in ("-", "NA", "N/A", "NONE", "OTHER"):
        return None
    for keywords, label in _INDUSTRY_KEYWORDS:
        if any(kw in cleaned for kw in keywords):
            return label
    return cleaned[:24]


def _dedupe_raw_stocks(raw_stocks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Drop duplicate rows for the same symbol (upstream feeds occasionally
    return a constituent twice with different quotes). The last row wins:
    it is the freshest quote for that symbol. The index row is deduped too.
    """
    by_symbol: Dict[str, Dict[str, Any]] = {}
    order: List[str] = []
    for item in raw_stocks:
        sym = str(item.get("symbol", "")).upper().strip()
        if not sym:
            continue
        if sym not in by_symbol:
            order.append(sym)
        by_symbol[sym] = item
    return [by_symbol[sym] for sym in order]


def compute_stock_flow(raw: Dict[str, Any], sector_map: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """Compute intraday Money Flow Multiplier and signed estimated flow (INR Cr)."""
    mapping = sector_map if sector_map is not None else SECTOR_MAP
    symbol = str(raw.get("symbol", "")).upper().strip()
    price = float(raw.get("price") or raw.get("lastPrice") or 0.0)
    prev_close_raw = raw.get("prev_close") if raw.get("prev_close") is not None else raw.get("previousClose")
    prev_close = float(prev_close_raw) if prev_close_raw else price
    day_low = float(raw.get("day_low") or raw.get("dayLow") or price)
    day_high = float(raw.get("day_high") or raw.get("dayHigh") or price)
    volume = float(raw.get("volume") or raw.get("totalTradedVolume") or 0.0)

    # NSE sometimes provides totalTradedValue in INR directly; fallback to price * volume
    raw_val = raw.get("totalTradedValue")
    traded_value_cr = float(raw_val) / 1e7 if raw_val else (price * volume) / 1e7

    # Single source of truth for the day change: derive it from the same
    # price / prev_close pair the UI shows, so the displayed rupee change
    # and the displayed % can never disagree in sign. The provider's
    # pChange is only a fallback when no usable prev_close is present
    # (it can be computed against a different close than the one shown).
    if prev_close_raw:
        change_pct = ((price - prev_close) / prev_close) * 100.0
    else:
        change_pct = float(
            raw.get("change_pct")
            if raw.get("change_pct") is not None
            else raw.get("pChange")
            if raw.get("pChange") is not None
            else 0.0
        )

    span = max(day_high - day_low, 0.01)
    mfm = ((price - day_low) - (day_high - price)) / span
    if raw.get("est_flow_cr_override") is not None:
        est_flow_cr = float(raw["est_flow_cr_override"])
        pressure_pct = int(raw.get("pressure_pct_override") or min(100, max(8, round(abs(mfm) * 100))))
    else:
        est_flow_cr = traded_value_cr * mfm
        pressure_pct = min(100, max(8, round(abs(mfm) * 100)))

    meta = raw.get("meta")
    meta_dict = meta if isinstance(meta, dict) else {}
    sector = raw.get("sector") or mapping.get(symbol)
    if not sector:
        sector = _normalize_industry(meta_dict.get("industry")) or "OTHER"

    return {
        "symbol": symbol,
        "name": raw.get("name") or meta_dict.get("companyName") or symbol,
        "sector": sector,
        "price": round(price, 2),
        "prev_close": round(prev_close, 2),
        "day_low": round(day_low, 2),
        "day_high": round(day_high, 2),
        "w52_low": round(float(raw.get("w52_low") or raw.get("yearLow") or day_low), 2),
        "w52_high": round(float(raw.get("w52_high") or raw.get("yearHigh") or day_high), 2),
        "change_pct": round(change_pct, 2),
        "volume": int(volume),
        "traded_value_cr": round(traded_value_cr, 2),
        "mfm": round(mfm, 4),
        "est_flow_cr": round(est_flow_cr, 2),
        "pressure_pct": pressure_pct,
        "direction": "INFLOW" if est_flow_cr >= 0 else "OUTFLOW",
    }


def build_flow_snapshot(
    raw_stocks: List[Dict[str, Any]],
    market_status: str = "LIVE",
    index_symbols: Tuple[str, ...] = ("NIFTY 50", "^NSEI"),
    index_label: str = "NIFTY 50",
    sector_map: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Build complete market -> sectors -> stocks payload for WebSocket broadcast.

    Totals reconcile by construction: ``breadth.net_flow_cr`` is the sum of
    the (deduplicated) stock flows, and each sector's ``net_flow_cr`` is the
    sum of its own stocks, so the header total, the sector totals and the
    stock list always add up to the same number.
    """
    raw_stocks = _dedupe_raw_stocks(raw_stocks)
    upper_index_syms = {s.upper() for s in index_symbols}
    index_row = next(
        (item for item in raw_stocks if str(item.get("symbol", "")).upper() in upper_index_syms),
        None,
    )
    index_info = None
    if index_row:
        idx_price = float(index_row.get("price") or index_row.get("lastPrice") or 0.0)
        idx_prev_raw = index_row.get("prev_close") if index_row.get("prev_close") is not None else index_row.get("previousClose")
        idx_prev = float(idx_prev_raw) if idx_prev_raw else idx_price
        idx_change = (
            float(index_row.get("change"))
            if index_row.get("change") is not None
            else (idx_price - idx_prev)
        )
        # Same rule as compute_stock_flow: derive % from the displayed
        # price / prev_close pair; provider pChange only if no prev close.
        if idx_prev_raw:
            idx_pct = ((idx_price - idx_prev) / idx_prev) * 100.0
            idx_pct_source = "derived from price and previous close"
        else:
            idx_pct = (
                float(index_row.get("change_pct"))
                if index_row.get("change_pct") is not None
                else float(index_row.get("pChange"))
                if index_row.get("pChange") is not None
                else 0.0
            )
            idx_pct_source = "provider"
        index_info = {
            "symbol": index_label,
            "price": round(idx_price, 2),
            "prev_close": round(idx_prev, 2),
            "change": round(idx_change, 2),
            "change_pct": round(idx_pct, 2),
            "change_pct_source": idx_pct_source,
        }

    stocks = [
        compute_stock_flow(item, sector_map=sector_map)
        for item in raw_stocks
        if str(item.get("symbol", "")).upper() not in upper_index_syms
    ]

    sector_buckets: Dict[str, List[Dict[str, Any]]] = {}
    for st in stocks:
        sector_buckets.setdefault(st["sector"], []).append(st)

    sectors = []
    for name, items in sector_buckets.items():
        net_flow = sum(x["est_flow_cr"] for x in items)
        avg_pct = sum(x["change_pct"] for x in items) / max(len(items), 1)
        sectors.append({
            "name": name,
            "stock_count": len(items),
            "net_flow_cr": round(net_flow, 2),
            "avg_change_pct": round(avg_pct, 2),
            "direction": "INFLOW" if net_flow >= 0 else "OUTFLOW",
        })

    sectors.sort(key=lambda s: abs(s["net_flow_cr"]), reverse=True)
    stocks.sort(key=lambda s: abs(s["est_flow_cr"]), reverse=True)

    buy_pressure = sum(1 for s in stocks if s["est_flow_cr"] >= 0)
    sell_pressure = len(stocks) - buy_pressure
    net_market_flow = round(sum(s["est_flow_cr"] for s in stocks), 2)

    return {
        "market_status": market_status,
        "index": index_info,
        "breadth": {
            "total": len(stocks),
            "buy_pressure": buy_pressure,
            "sell_pressure": sell_pressure,
            "net_flow_cr": net_market_flow,
        },
        "top_sectors": sectors[:6],
        "all_sectors": sectors,
        "stocks": stocks,
    }
