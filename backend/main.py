"""FastAPI backend: NSE Nifty 50 poller (with Yahoo Finance fallback), WebSocket broadcaster, and EOD FII/DII."""

from __future__ import annotations

import asyncio
import hmac
import json
import os
import time
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import httpx
from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from flow_engine import INDICES_CONFIG, SECTOR_MAP, build_flow_snapshot
from nse_client import NSEClient, dedupe_deals, format_nse_error, mark_transfer_pairs, normalize_deal_record
from stock_advisor import build_stock_analysis
from swing_engine import CANDIDATE_EXIT, CANDIDATE_STRAT, trades_for_symbol
from suggestions import nifty_regime, sort_suggestions, suggestion_row
from technicals import (
    compute_moving_averages,
    compute_resistance_zones,
    compute_smc_snapshot,
    compute_support_zones,
    compute_technical_summary,
    normalize_daily_candles,
)
from yahoo_client import YahooFinanceClient

IST = timezone(timedelta(hours=5, minutes=30))

nse = NSEClient()
yahoo = YahooFinanceClient()
clients: Set[WebSocket] = set()
EMPTY_SNAPSHOT: Dict[str, Any] = {"market_status": "INITIALIZING", "breadth": {}, "top_sectors": [], "stocks": []}
index_snapshots: Dict[str, Dict[str, Any]] = {
    cfg["key"]: dict(EMPTY_SNAPSHOT) for cfg in INDICES_CONFIG
}
available_indices_meta = [{"key": cfg["key"], "label": cfg["label"]} for cfg in INDICES_CONFIG]
BROAD_ACTIVE_WINDOW_SEC = 300.0
BROAD_STALE_SEC = 120.0
nse_blocked_until: float = 0.0
broad_active_until: Dict[str, float] = {}
broad_full_fetched_at: Dict[str, float] = {}
broad_is_partial: Dict[str, bool] = {}
_broad_fetch_locks: Dict[str, asyncio.Lock] = {}
RANGE_MAP = {"5d": "5d", "1m": "1mo", "3m": "3mo"}
CHART_DAILY_SLICES: Dict[str, int] = {"1w": 7, "3m": 63, "6m": 126, "1y": 252, "5y": 1260}
ALLOWED_CHART_INTERVALS = ("1m", "5m", "15m", "1h", "1d")
range_cache: Dict[tuple[str, str], tuple[float, Dict[str, Any]]] = {}
daily_chart_cache: Dict[str, tuple[float, List[Dict[str, Any]]]] = {}
intraday_chart_cache: Dict[tuple[str, str, str], tuple[float, List[Dict[str, Any]]]] = {}
fundamentals_cache: Dict[str, tuple[float, Optional[Dict[str, Any]]]] = {}
nse_stock_info_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}
nse_deals_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}
participant_oi_cache: Optional[tuple[float, Optional[Dict[str, Any]]]] = None
FII_DII_HISTORY_PATH = Path(
    os.getenv("FII_DII_HISTORY_PATH", str(Path(__file__).parent / "fii_dii_history.json"))
).expanduser()
DEALS_HISTORY_PATH = Path(
    os.getenv("DEALS_HISTORY_PATH", str(Path(__file__).parent / "deals_history.json"))
).expanduser()
FII_DII_WRITE_TOKEN = os.getenv("FII_DII_WRITE_TOKEN", "")


class FiiDiiEntryRequest(BaseModel):
    date: date
    fii_buy: float = Field(ge=0, allow_inf_nan=False)
    fii_sell: float = Field(ge=0, allow_inf_nan=False)
    dii_buy: float = Field(ge=0, allow_inf_nan=False)
    dii_sell: float = Field(ge=0, allow_inf_nan=False)


def _parse_num(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if not val:
        return 0.0
    return float(str(val).replace(",", "").strip() or 0.0)


def _normalize_date(raw_date: str) -> str:
    txt = (raw_date or "").strip()
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d-%B-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(txt, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    raise ValueError(f"Invalid date: {raw_date!r}")


def _load_fii_dii_history() -> List[Dict[str, Any]]:
    if not FII_DII_HISTORY_PATH.exists():
        return []
    try:
        rows = json.loads(FII_DII_HISTORY_PATH.read_text(encoding="utf-8"))
        if isinstance(rows, list):
            return sorted(rows, key=lambda r: str(r.get("date", "")), reverse=True)
    except Exception:
        pass
    return []


def _save_fii_dii_history(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    ordered = sorted(rows, key=lambda r: str(r.get("date", "")), reverse=True)[:90]
    FII_DII_HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)
    temp_path = FII_DII_HISTORY_PATH.with_suffix(FII_DII_HISTORY_PATH.suffix + ".tmp")
    temp_path.write_text(json.dumps(ordered, indent=2), encoding="utf-8")
    temp_path.replace(FII_DII_HISTORY_PATH)
    return ordered


def _load_deals_history() -> List[Dict[str, Any]]:
    if not DEALS_HISTORY_PATH.exists():
        return []
    try:
        rows = json.loads(DEALS_HISTORY_PATH.read_text(encoding="utf-8"))
        if isinstance(rows, list):
            return dedupe_deals(rows)
    except Exception:
        pass
    return []


def _save_deals_history(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    cutoff = (datetime.now(IST) - timedelta(days=180)).strftime("%Y-%m-%d")
    filtered = [
        r for r in dedupe_deals(rows)
        if not r.get("date") or str(r.get("date")) >= cutoff
    ][:1500]
    DEALS_HISTORY_PATH.parent.mkdir(parents=True, exist_ok=True)
    temp_path = DEALS_HISTORY_PATH.with_suffix(DEALS_HISTORY_PATH.suffix + ".tmp")
    temp_path.write_text(json.dumps(filtered, indent=2), encoding="utf-8")
    temp_path.replace(DEALS_HISTORY_PATH)
    return filtered


def _merge_deals_into_history(
    bulk_deals: List[Dict[str, Any]],
    block_deals: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    incoming: List[Dict[str, Any]] = []
    for kind, items in (("BULK", bulk_deals), ("BLOCK", block_deals)):
        for item in items:
            if not isinstance(item, dict):
                continue
            norm = normalize_deal_record(item, kind=kind, source=str(item.get("source") or "NSE_LIVE"))
            if norm and norm.get("date"):
                incoming.append(norm)
    if not incoming:
        return _load_deals_history()
    existing = _load_deals_history()
    return _save_deals_history(existing + incoming)


def _authorize_fii_dii_write(authorization: str | None) -> None:
    if FII_DII_WRITE_TOKEN and not hmac.compare_digest(
        authorization or "", f"Bearer {FII_DII_WRITE_TOKEN}"
    ):
        raise HTTPException(status_code=401, detail="A valid FII/DII write token is required.")


def _upsert_fii_dii_entry(
    date_str: str,
    fii_buy: float,
    fii_sell: float,
    dii_buy: float,
    dii_sell: float,
    source: str = "MANUAL",
) -> List[Dict[str, Any]]:
    iso_date = _normalize_date(date_str)
    fii_net = round(fii_buy - fii_sell, 2)
    dii_net = round(dii_buy - dii_sell, 2)
    entry = {
        "date": iso_date,
        "fii_buy": round(fii_buy, 2),
        "fii_sell": round(fii_sell, 2),
        "fii_net": fii_net,
        "dii_buy": round(dii_buy, 2),
        "dii_sell": round(dii_sell, 2),
        "dii_net": dii_net,
        "total_buy": round(fii_buy + dii_buy, 2),
        "total_sell": round(fii_sell + dii_sell, 2),
        "total_net": round(fii_net + dii_net, 2),
        "source": source,
    }
    rows = [r for r in _load_fii_dii_history() if r.get("date") != iso_date]
    rows.append(entry)
    return _save_fii_dii_history(rows)


def _build_fii_dii_totals(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "days": len(rows),
        "fii_buy": round(sum(float(r.get("fii_buy", 0)) for r in rows), 2),
        "fii_sell": round(sum(float(r.get("fii_sell", 0)) for r in rows), 2),
        "fii_net": round(sum(float(r.get("fii_net", 0)) for r in rows), 2),
        "dii_buy": round(sum(float(r.get("dii_buy", 0)) for r in rows), 2),
        "dii_sell": round(sum(float(r.get("dii_sell", 0)) for r in rows), 2),
        "dii_net": round(sum(float(r.get("dii_net", 0)) for r in rows), 2),
        "total_buy": round(sum(float(r.get("total_buy", 0)) for r in rows), 2),
        "total_sell": round(sum(float(r.get("total_sell", 0)) for r in rows), 2),
        "total_net": round(sum(float(r.get("total_net", 0)) for r in rows), 2),
    }


def _record_nse_fii_dii(fii_dii_rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not fii_dii_rows:
        return _load_fii_dii_history()
    fii_row = next((r for r in fii_dii_rows if "FII" in str(r.get("category", "")).upper()), None)
    dii_row = next((r for r in fii_dii_rows if "DII" in str(r.get("category", "")).upper()), None)
    if not fii_row and not dii_row:
        return _load_fii_dii_history()
    raw_date = str((fii_row or dii_row or {}).get("date") or "")
    if not raw_date:
        return _load_fii_dii_history()
    try:
        return _upsert_fii_dii_entry(
            date_str=raw_date,
            fii_buy=_parse_num(fii_row.get("buyValue") if fii_row else 0),
            fii_sell=_parse_num(fii_row.get("sellValue") if fii_row else 0),
            dii_buy=_parse_num(dii_row.get("buyValue") if dii_row else 0),
            dii_sell=_parse_num(dii_row.get("sellValue") if dii_row else 0),
            source="NSE",
        )
    except (TypeError, ValueError) as exc:
        print(f"[Institutional Poller] skipping malformed NSE FII/DII row: {exc}")
        return _load_fii_dii_history()


INSTITUTIONAL_BLOCK_COOLDOWN_SEC = 600
institutional_blocked_until: float = 0.0
_initial_hist = _load_fii_dii_history()
latest_institutional: Dict[str, Any] = {
    "fii_dii_cash": [],
    "history": _initial_hist,
    "totals": _build_fii_dii_totals(_initial_hist),
    "bulk_deals": [],
    "block_deals": [],
    "updated_at_ist": None,
    "error": None,
}


def combined_snapshot_payload() -> Dict[str, Any]:
    primary = index_snapshots.get("NIFTY 50", dict(EMPTY_SNAPSHOT))
    avail = [{"key": cfg["key"], "label": cfg["label"]} for cfg in INDICES_CONFIG]
    return {
        **primary,
        "available_indices": avail,
        "indices": index_snapshots,
    }


def is_market_hours() -> bool:
    now = datetime.now(IST)
    if now.weekday() >= 5:
        return False
    mins = now.hour * 60 + now.minute
    return (9 * 60 + 15) <= mins <= (15 * 60 + 30)


async def broadcast(payload: Dict[str, Any]) -> None:
    stale = []
    for ws in list(clients):
        try:
            await ws.send_json(payload)
        except Exception:
            stale.append(ws)
    for ws in stale:
        clients.discard(ws)


def _build_index_snapshot(
    cfg: Dict[str, Any],
    rows: List[Dict[str, Any]],
    snap_source: str,
    market_status: Optional[str] = None,
    ts_ist: Optional[str] = None,
) -> Dict[str, Any]:
    key = cfg["key"]
    status = market_status or ("LIVE" if is_market_hours() else "CLOSED")
    snap = build_flow_snapshot(
        rows,
        market_status=status,
        index_symbols=(cfg["nse_name"], key, cfg["yahoo_ticker"]),
        index_label=key,
        sector_map=cfg["sectors"],
    )
    snap["source"] = snap_source
    if snap.get("index"):
        # change_pct is derived from the displayed price / previous-close
        # pair (see flow_engine); the source label only says where the
        # underlying quote came from.
        snap["index"]["change_pct_source"] = (
            "NSE quote; % derived from price and previous close"
            if snap_source == "NSE"
            else "Calculated from provider price and previous close"
        )
    snap["updated_at_ist"] = ts_ist or datetime.now(IST).isoformat(timespec="seconds")
    return snap


def _collect_non_broad_nse_rows(
    raw_by_index: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, Dict[str, Any]]:
    """Index already-fetched non-broad NSE stock rows by uppercase symbol for reuse."""
    by_sym: Dict[str, Dict[str, Any]] = {}
    for cfg in INDICES_CONFIG:
        if cfg.get("broad"):
            continue
        idx_rows = raw_by_index.get(cfg["key"]) or []
        idx_syms = {cfg["nse_name"].upper(), cfg["key"].upper(), cfg["yahoo_ticker"].upper()}
        for row in idx_rows:
            sym = str(row.get("symbol", "")).upper().strip()
            if sym and sym not in idx_syms and sym not in by_sym:
                by_sym[sym] = row
    return by_sym


async def _fetch_indices_cycle() -> tuple[Dict[str, Any], Dict[str, str], Set[str]]:
    global nse_blocked_until
    raw_by_index: Dict[str, Any] = {}
    source_by_index: Dict[str, str] = {}
    partial_broad_keys: Set[str] = set()
    now_mono = time.monotonic()

    if now_mono >= nse_blocked_until:
        results = await asyncio.gather(
            *(nse.fetch_index(cfg["nse_name"]) for cfg in INDICES_CONFIG),
            return_exceptions=True,
        )
        nse_errors = [result for result in results if isinstance(result, Exception)]
        for cfg, rows in zip(INDICES_CONFIG, results):
            if isinstance(rows, Exception) or not rows:
                continue
            raw_by_index[cfg["key"]] = rows
            source_by_index[cfg["key"]] = "NSE"
        if nse_errors and not raw_by_index:
            status_codes = [
                err.response.status_code
                for err in nse_errors
                if isinstance(err, httpx.HTTPStatusError) and err.response is not None
            ]
            cooldown = 600 if any(code in (401, 403) for code in status_codes) else 60
            nse_blocked_until = now_mono + cooldown
            print(f"[NSE Poller] all index requests failed ({nse_errors[0]}); retrying in {cooldown}s.")
        elif nse_errors:
            print(
                f"[NSE Poller] {len(nse_errors)} index request(s) failed; "
                "retaining successful NSE data and filling gaps from Yahoo Finance."
            )

    missing_cfgs = [cfg for cfg in INDICES_CONFIG if cfg["key"] not in raw_by_index]
    if missing_cfgs:
        try:
            full_broad_keys: Set[str] = set()
            yahoo_tickers: Dict[str, str] = {}
            for cfg in missing_cfgs:
                key = cfg["key"]
                yahoo_tickers[cfg["yahoo_ticker"]] = cfg["nse_name"]
                if cfg.get("broad"):
                    is_active = now_mono < broad_active_until.get(key, 0.0)
                    has_initial_quote = bool((index_snapshots.get(key) or {}).get("index"))
                    if is_active or not has_initial_quote:
                        full_broad_keys.add(key)
                        for sym in cfg["sectors"].keys():
                            yahoo_tickers[f"{sym}.NS"] = sym
                else:
                    for sym in cfg["sectors"].keys():
                        yahoo_tickers[f"{sym}.NS"] = sym

            quotes = await yahoo.fetch_quotes_map(yahoo_tickers)
            nse_stock_rows = _collect_non_broad_nse_rows(raw_by_index)

            for cfg in missing_cfgs:
                key = cfg["key"]
                rows = []
                idx_quote = quotes.get(cfg["yahoo_ticker"])
                if idx_quote:
                    rows.append({**idx_quote, "symbol": cfg["nse_name"]})
                for sym in cfg["sectors"].keys():
                    st_quote = quotes.get(f"{sym}.NS")
                    if st_quote:
                        rows.append(st_quote)
                    elif cfg.get("broad") and sym.upper() in nse_stock_rows:
                        rows.append(nse_stock_rows[sym.upper()])
                if rows:
                    raw_by_index[key] = rows
                    source_by_index[key] = "YAHOO_FINANCE"
                    if cfg.get("broad") and key not in full_broad_keys:
                        partial_broad_keys.add(key)
        except Exception as exc:
            print(f"[Yahoo Fallback] error: {exc}")

    return raw_by_index, source_by_index, partial_broad_keys


async def poll_nse_loop() -> None:
    error_backoff = 15
    closed_snapshot_fetched = False

    while True:
        market_open = is_market_hours()
        if market_open:
            closed_snapshot_fetched = False
        elif closed_snapshot_fetched:
            await asyncio.sleep(60)
            continue

        raw_by_index, source_by_index, partial_broad_keys = await _fetch_indices_cycle()

        if raw_by_index:
            market_open = is_market_hours()
            status = "LIVE" if market_open else "CLOSED"
            ts_ist = datetime.now(IST).isoformat(timespec="seconds")

            for cfg in INDICES_CONFIG:
                key = cfg["key"]
                rows = raw_by_index.get(key)
                if not rows:
                    continue
                snap_source = source_by_index.get(key, "UNKNOWN")
                index_snapshots[key] = _build_index_snapshot(
                    cfg,
                    rows,
                    snap_source,
                    market_status=status,
                    ts_ist=ts_ist,
                )
                if cfg.get("broad"):
                    if key in partial_broad_keys:
                        broad_is_partial[key] = True
                        broad_full_fetched_at.pop(key, None)
                    else:
                        broad_is_partial[key] = False
                        broad_full_fetched_at[key] = time.monotonic()

            for cfg in INDICES_CONFIG:
                key = cfg["key"]
                if key not in raw_by_index:
                    index_snapshots[key] = {
                        **index_snapshots.get(key, dict(EMPTY_SNAPSHOT)),
                        "error": "No fresh quote received from NSE or Yahoo Finance.",
                    }

            await broadcast(combined_snapshot_payload())
            error_backoff = 15
            has_nse_data = "NSE" in source_by_index.values()
            sleep_s = (6 if has_nse_data else 20) if market_open else 60
            if not market_open and len(raw_by_index) == len(INDICES_CONFIG):
                closed_snapshot_fetched = True
                print("[Poller] Complete closing snapshot fetched; pausing until the next market session.")
            await asyncio.sleep(sleep_s)
        else:
            err_msg = "Unable to fetch Indian market index quotes from NSE or Yahoo Finance."
            for key in list(index_snapshots.keys()):
                index_snapshots[key] = {**index_snapshots[key], "error": err_msg}
            await broadcast(combined_snapshot_payload())
            await asyncio.sleep(error_backoff)
            error_backoff = min(error_backoff * 2, 120)


def _is_nse_blocked_error(exc: Exception) -> bool:
    return (
        isinstance(exc, httpx.HTTPStatusError)
        and exc.response is not None
        and exc.response.status_code in (401, 403)
    )


async def refresh_institutional_data(force: bool = False) -> Dict[str, Any]:
    global latest_institutional, institutional_blocked_until
    now_mono = time.monotonic()
    if not force and now_mono < institutional_blocked_until:
        hist = _load_fii_dii_history()
        latest_institutional = {
            **latest_institutional,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
        }
        return latest_institutional

    tracked_symbols = {stock for cfg in INDICES_CONFIG for stock in cfg["sectors"]}
    fii_dii = []
    deals = {"bulk_deals": [], "block_deals": []}
    errors: List[str] = []
    blocked = False

    try:
        fii_dii = await nse.fetch_fii_dii_cash()
    except Exception as exc:
        blocked = _is_nse_blocked_error(exc)
        errors.append(format_nse_error(exc))

    if not blocked:
        try:
            deals = await nse.fetch_large_deals(tracked_symbols)
        except Exception as exc:
            if _is_nse_blocked_error(exc):
                blocked = True
            err_msg = format_nse_error(exc)
            if err_msg not in errors:
                errors.append(err_msg)

    if blocked:
        institutional_blocked_until = time.monotonic() + INSTITUTIONAL_BLOCK_COOLDOWN_SEC
    elif not errors:
        institutional_blocked_until = 0.0

    deduped_error = "; ".join(dict.fromkeys(errors)) if errors else None

    if fii_dii or deals["bulk_deals"] or deals["block_deals"]:
        hist = _record_nse_fii_dii(fii_dii) if fii_dii else _load_fii_dii_history()
        if deals["bulk_deals"] or deals["block_deals"]:
            try:
                _merge_deals_into_history(deals["bulk_deals"], deals["block_deals"])
            except Exception:
                pass
        latest_institutional = {
            "fii_dii_cash": fii_dii,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
            "bulk_deals": deals["bulk_deals"],
            "block_deals": deals["block_deals"],
            "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
            "error": deduped_error,
        }
    elif errors:
        hist = _load_fii_dii_history()
        latest_institutional = {
            **latest_institutional,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
            "error": deduped_error,
        }
        print(f"[Institutional Poller] transient error: {deduped_error}")
    else:
        hist = _load_fii_dii_history()
        latest_institutional = {
            **latest_institutional,
            "history": hist,
            "totals": _build_fii_dii_totals(hist),
            "error": None,
        }
    return latest_institutional


async def poll_institutional_loop() -> None:
    while True:
        try:
            await refresh_institutional_data()
        except Exception as exc:
            print(f"[Institutional Poller] unexpected error: {exc}")
        await asyncio.sleep(900)  # Refresh every 15 minutes


@asynccontextmanager
async def lifespan(_: FastAPI):
    t1 = asyncio.create_task(poll_nse_loop())
    t2 = asyncio.create_task(poll_institutional_loop())
    try:
        yield
    finally:
        t1.cancel()
        t2.cancel()
        await nse.close()
        await yahoo.close()


DEFAULT_CORS_ALLOWED_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
DEFAULT_CORS_ALLOWED_ORIGIN_REGEX = (
    r"^https://nifty50-follow-the-money(?:-[a-z0-9-]+)?\.onrender\.com$"
)


def parse_cors_origins(raw: str) -> List[str]:
    """Parse comma-separated CORS origins, stripping whitespace and trailing slashes."""
    origins: List[str] = []
    for item in raw.split(","):
        cleaned = item.strip().rstrip("/")
        if cleaned:
            origins.append(cleaned)
    return origins


def resolve_cors_origin_regex(raw: Optional[str]) -> Optional[str]:
    """Return configured CORS origin regex, defaulting to Render frontend origins."""
    if raw is None:
        return DEFAULT_CORS_ALLOWED_ORIGIN_REGEX
    cleaned = raw.strip()
    return cleaned or None


def configure_cors(
    target_app: FastAPI,
    origins_raw: Optional[str] = None,
    origin_regex_raw: Optional[str] = None,
) -> tuple[List[str], Optional[str]]:
    """Attach CORSMiddleware using CORS_ALLOWED_ORIGINS and CORS_ALLOWED_ORIGIN_REGEX."""
    raw_origins = (
        os.getenv("CORS_ALLOWED_ORIGINS", DEFAULT_CORS_ALLOWED_ORIGINS)
        if origins_raw is None
        else origins_raw
    )
    raw_regex = (
        os.getenv("CORS_ALLOWED_ORIGIN_REGEX", DEFAULT_CORS_ALLOWED_ORIGIN_REGEX)
        if origin_regex_raw is None
        else origin_regex_raw
    )
    origins = parse_cors_origins(raw_origins)
    origin_regex = resolve_cors_origin_regex(raw_regex)
    target_app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_origin_regex=origin_regex,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    return origins, origin_regex


app = FastAPI(title="Nifty 50 Follow the Money API", lifespan=lifespan)
# Render deployment note: Render frontend origins (e.g. https://nifty50-follow-the-money-1.onrender.com)
# are allowed out of the box via CORS_ALLOWED_ORIGIN_REGEX, while CORS_ALLOWED_ORIGINS covers localhost
# and custom origins (whitespace and trailing slashes are stripped automatically).
cors_origins, cors_origin_regex = configure_cors(app)


def _needs_broad_on_demand(norm: str, now_mono: float) -> bool:
    snap = index_snapshots.get(norm) or {}
    if not snap.get("stocks") or broad_is_partial.get(norm, False):
        return True
    last_full = broad_full_fetched_at.get(norm)
    if last_full is not None:
        return (now_mono - last_full) > BROAD_STALE_SEC
    updated_at = snap.get("updated_at_ist")
    if updated_at:
        try:
            dt = datetime.fromisoformat(str(updated_at))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=IST)
            return (datetime.now(IST) - dt).total_seconds() > BROAD_STALE_SEC
        except ValueError:
            return True
    return False


async def _fetch_broad_index_on_demand(cfg: Dict[str, Any]) -> None:
    global nse_blocked_until
    key = cfg["key"]
    now_mono = time.monotonic()
    rows: List[Dict[str, Any]] = []
    snap_source = ""

    if now_mono >= nse_blocked_until:
        try:
            rows = await nse.fetch_index(cfg["nse_name"]) or []
            if rows:
                snap_source = "NSE"
        except Exception as exc:
            status_code = (
                exc.response.status_code
                if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None
                else None
            )
            cooldown = 600 if status_code in (401, 403) else 60
            nse_blocked_until = time.monotonic() + cooldown
            print(f"[On-Demand Snapshot] NSE failed for {key}: {format_nse_error(exc)}")
            rows = []

    if not rows:
        ticker_map: Dict[str, str] = {cfg["yahoo_ticker"]: cfg["nse_name"]}
        for sym in cfg["sectors"].keys():
            ticker_map[f"{sym}.NS"] = sym
        try:
            quotes = await yahoo.fetch_quotes_map(ticker_map)
            idx_quote = quotes.get(cfg["yahoo_ticker"])
            if idx_quote:
                rows.append({**idx_quote, "symbol": cfg["nse_name"]})
            for sym in cfg["sectors"].keys():
                st_quote = quotes.get(f"{sym}.NS")
                if st_quote:
                    rows.append(st_quote)
            if rows:
                snap_source = "YAHOO_FINANCE"
        except Exception as exc:
            print(f"[On-Demand Snapshot] Yahoo fallback error for {key}: {exc}")

    if rows:
        index_snapshots[key] = _build_index_snapshot(cfg, rows, snap_source)
        broad_is_partial[key] = False
        broad_full_fetched_at[key] = time.monotonic()
    else:
        existing = index_snapshots.get(key, dict(EMPTY_SNAPSHOT))
        index_snapshots[key] = {
            **existing,
            "error": "No fresh quote received from NSE or Yahoo Finance.",
        }


@app.get("/api/snapshot")
async def get_snapshot(index: str = "ALL", range: str = "today") -> Dict[str, Any]:
    norm = index.strip().upper().replace("_", " ")
    if norm == "NIFTY BANK":
        norm = "BANK NIFTY"
    r_key = range.strip().lower()

    if r_key in RANGE_MAP:
        cfg = next((c for c in INDICES_CONFIG if c["key"] == norm), None)
        target_key = cfg["key"] if cfg else "NIFTY 50"
        if cfg is None:
            cfg = INDICES_CONFIG[0]
        if cfg.get("broad"):
            broad_active_until[target_key] = time.monotonic() + BROAD_ACTIVE_WINDOW_SEC
        cache_key = (target_key, r_key)
        cached = range_cache.get(cache_key)
        if cached and (time.monotonic() - cached[0]) < 300:
            return cached[1]

        ticker_map: Dict[str, str] = {cfg["yahoo_ticker"]: cfg["nse_name"]}
        for sym in cfg["sectors"].keys():
            ticker_map[f"{sym}.NS"] = sym

        quotes = await yahoo.fetch_range_quotes(ticker_map, RANGE_MAP[r_key])
        rows = []
        if cfg["yahoo_ticker"] in quotes:
            rows.append({**quotes[cfg["yahoo_ticker"]], "symbol": cfg["nse_name"]})
        for sym in cfg["sectors"].keys():
            if f"{sym}.NS" in quotes:
                rows.append(quotes[f"{sym}.NS"])

        if rows:
            status = "LIVE" if is_market_hours() else "CLOSED"
            snap = build_flow_snapshot(
                rows,
                market_status=status,
                index_symbols=(cfg["nse_name"], target_key, cfg["yahoo_ticker"]),
                index_label=target_key,
                sector_map=cfg["sectors"],
            )
            snap["source"] = f"YAHOO_FINANCE ({r_key.upper()})"
            if snap.get("index"):
                snap["index"]["change_pct_source"] = (
                    "Calculated from Yahoo Finance period start and latest price"
                )
            snap["range"] = r_key
            snap["updated_at_ist"] = datetime.now(IST).isoformat(timespec="seconds")
            range_cache[cache_key] = (time.monotonic(), snap)
            return snap
        return {
            **index_snapshots.get(target_key, dict(EMPTY_SNAPSHOT)),
            "range": r_key,
            "error": f"Unable to fetch {r_key} historical data.",
        }

    cfg = next((c for c in INDICES_CONFIG if c["key"] == norm), None)
    if cfg and cfg.get("broad"):
        now_mono = time.monotonic()
        if _needs_broad_on_demand(norm, now_mono):
            lock = _broad_fetch_locks.setdefault(norm, asyncio.Lock())
            async with lock:
                if _needs_broad_on_demand(norm, time.monotonic()):
                    await _fetch_broad_index_on_demand(cfg)
        broad_active_until[norm] = time.monotonic() + BROAD_ACTIVE_WINDOW_SEC
        return index_snapshots.get(norm, dict(EMPTY_SNAPSHOT))

    if norm in index_snapshots:
        return index_snapshots[norm]
    return combined_snapshot_payload()


def _find_stock_and_sector_snapshot(symbol: str) -> tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    for key in ["NIFTY 50", *[cfg["key"] for cfg in INDICES_CONFIG if cfg["key"] != "NIFTY 50"]]:
        snap = index_snapshots.get(key) or {}
        stock_row = next((s for s in (snap.get("stocks") or []) if str(s.get("symbol", "")).upper() == symbol), None)
        if stock_row:
            sec_name = stock_row.get("sector")
            sec_row = next((sec for sec in (snap.get("all_sectors") or []) if sec.get("name") == sec_name), None)
            return stock_row, sec_row
    return None, None


def _resolve_sector_for_symbol(symbol: str) -> str:
    for cfg in INDICES_CONFIG:
        if symbol in cfg["sectors"]:
            return str(cfg["sectors"][symbol])
    return SECTOR_MAP.get(symbol, "OTHER")


async def _get_cached_daily_and_nifty(
    symbol: str,
    include_intraday: bool = True,
) -> tuple[Optional[List[Dict[str, Any]]], Optional[List[Dict[str, Any]]], Optional[List[Dict[str, Any]]]]:
    now_mono = time.monotonic()
    cached_daily = daily_chart_cache.get(symbol)
    daily_fresh = cached_daily[1] if cached_daily and (now_mono - cached_daily[0]) < 300 else None

    cached_nifty = daily_chart_cache.get("^NSEI")
    nifty_fresh = cached_nifty[1] if cached_nifty and (now_mono - cached_nifty[0]) < 300 else None

    tasks: Dict[str, Any] = {}
    if include_intraday:
        tasks["intraday"] = yahoo.fetch_intraday_chart(symbol)
    if daily_fresh is None:
        tasks["daily"] = yahoo.fetch_daily_chart(symbol, yahoo_range="5y")
    if nifty_fresh is None:
        tasks["nifty"] = yahoo.fetch_index_daily_chart("^NSEI", yahoo_range="5y")

    results: Dict[str, Any] = {}
    if tasks:
        keys = list(tasks.keys())
        fetched = await asyncio.gather(*(tasks[k] for k in keys), return_exceptions=True)
        for k, val in zip(keys, fetched):
            results[k] = None if isinstance(val, Exception) else val

    candles = results.get("intraday") if include_intraday else None
    daily_raw = daily_fresh if daily_fresh is not None else results.get("daily")
    if daily_fresh is None and daily_raw:
        daily_chart_cache[symbol] = (time.monotonic(), daily_raw)

    nifty_raw = nifty_fresh if nifty_fresh is not None else results.get("nifty")
    if nifty_fresh is None and nifty_raw:
        daily_chart_cache["^NSEI"] = (time.monotonic(), nifty_raw)

    return candles, daily_raw, nifty_raw


def _resolve_intraday_yahoo_range(req_range: str, req_interval: str) -> tuple[str, str]:
    """Map requested (range, interval) into safe Yahoo Finance intraday limits."""
    if req_interval == "1m":
        return "7d", "1w"
    if req_interval in ("5m", "15m"):
        if req_range == "1w":
            return "7d", "1w"
        return "1mo", "1m"
    # 1h supports up to 2y cleanly
    hourly_map = {"1w": "7d", "3m": "3mo", "6m": "6mo", "1y": "1y", "5y": "2y"}
    return hourly_map[req_range], req_range


@app.get("/api/stocks/{symbol}/chart")
async def get_stock_chart(
    symbol: str,
    range: str = "6m",
    interval: str = "1d",
) -> Dict[str, Any]:
    normalized = symbol.strip().upper()
    known_symbols = {stock for cfg in INDICES_CONFIG for stock in cfg["sectors"]}
    if normalized not in known_symbols:
        raise HTTPException(status_code=404, detail="Stock is not part of a supported index.")

    norm_range = range.strip().lower()
    norm_interval = interval.strip().lower()
    if norm_range not in CHART_DAILY_SLICES:
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported range '{range}'. Allowed: {', '.join(CHART_DAILY_SLICES.keys())}.",
        )
    if norm_interval not in ALLOWED_CHART_INTERVALS:
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported interval '{interval}'. Allowed: {', '.join(ALLOWED_CHART_INTERVALS)}.",
        )

    if norm_interval == "1d":
        effective_range = norm_range
        _, daily_raw, nifty_raw = await _get_cached_daily_and_nifty(normalized, include_intraday=False)
        ordered_daily = normalize_daily_candles(daily_raw) if daily_raw else []
        candles = ordered_daily[-CHART_DAILY_SLICES[norm_range]:] if ordered_daily else []
        latest_day_intraday = None
    else:
        yahoo_range, effective_range = _resolve_intraday_yahoo_range(norm_range, norm_interval)
        now_mono = time.monotonic()
        cache_key = (normalized, norm_interval, yahoo_range)
        cached_series = intraday_chart_cache.get(cache_key)
        series_fresh = cached_series[1] if cached_series and (now_mono - cached_series[0]) < 60 else None

        if series_fresh is not None:
            _, daily_raw, nifty_raw = await _get_cached_daily_and_nifty(normalized, include_intraday=False)
            candles = series_fresh
        else:
            daily_task = _get_cached_daily_and_nifty(normalized, include_intraday=False)
            series_task = yahoo.fetch_chart_series(normalized, interval=norm_interval, yahoo_range=yahoo_range)
            daily_res, series_res = await asyncio.gather(daily_task, series_task, return_exceptions=True)
            if isinstance(daily_res, Exception):
                daily_raw, nifty_raw = None, None
            else:
                _, daily_raw, nifty_raw = daily_res
            candles = None if isinstance(series_res, Exception) else series_res
            if candles:
                intraday_chart_cache[cache_key] = (time.monotonic(), candles)

        ordered_daily = normalize_daily_candles(daily_raw) if daily_raw else []
        latest_day_intraday = None
        if candles:
            last_day = datetime.fromtimestamp(int(candles[-1]["time"]), tz=IST).date()
            latest_day_intraday = [
                bar for bar in candles
                if datetime.fromtimestamp(int(bar["time"]), tz=IST).date() == last_day
            ]

    if not candles and not ordered_daily:
        raise HTTPException(status_code=502, detail="Chart data is unavailable for this stock.")

    stock_snap, _ = _find_stock_and_sector_snapshot(normalized)
    live_price = float(stock_snap["price"]) if stock_snap and stock_snap.get("price") else None

    display_daily = ordered_daily[-252:] if ordered_daily else []
    moving_averages = (
        compute_moving_averages(ordered_daily, display_count=252)
        if ordered_daily
        else {"ma20": [], "ma50": [], "ma200": [], "latest": {"ma20": None, "ma50": None, "ma200": None}}
    )
    support_zones = (
        compute_support_zones(ordered_daily, lookback=252, max_zones=3)
        if ordered_daily
        else []
    )
    resistance_zones = (
        compute_resistance_zones(ordered_daily, lookback=252, max_zones=2)
        if ordered_daily
        else []
    )
    technical_summary = compute_technical_summary(
        ordered_daily,
        nifty_daily_candles=nifty_raw,
        intraday_candles=latest_day_intraday,
        current_price=live_price,
    )

    smc = compute_smc_snapshot(
        candles if candles else display_daily,
        ordered_daily,
        intraday_candles=latest_day_intraday,
    )

    return {
        "symbol": normalized,
        "interval": norm_interval,
        "chart_range": norm_range,
        "effective_range": effective_range,
        "source": "Yahoo Finance",
        "candles": candles or [],
        "daily_candles": display_daily,
        "moving_averages": moving_averages,
        "support_zones": support_zones,
        "resistance_zones": resistance_zones,
        "technical_summary": technical_summary,
        "smc": smc,
    }


async def _get_cached_symbol_deals(symbol: str, force: bool = False) -> Dict[str, Any]:
    """Fetch and merge live, persisted, and NSE historical Bulk/Block + PIT Insider/SAST deals."""
    sym = symbol.strip().upper()
    now_mono = time.monotonic()
    cached = nse_deals_cache.get(sym)
    if not force and cached and (now_mono - cached[0]) < 1800:
        return cached[1]

    saved = [d for d in _load_deals_history() if str(d.get("symbol", "")).upper() == sym]
    saved_bulk = [d for d in saved if str(d.get("kind", "")).upper() == "BULK"]
    saved_block = [d for d in saved if str(d.get("kind", "")).upper() == "BLOCK"]

    live_bulk = [
        norm
        for d in (latest_institutional.get("bulk_deals") or [])
        if str(d.get("symbol", "")).upper() == sym
        for norm in [normalize_deal_record(d, kind="BULK", symbol=sym, source="NSE_LIVE")]
        if norm
    ]
    live_block = [
        norm
        for d in (latest_institutional.get("block_deals") or [])
        if str(d.get("symbol", "")).upper() == sym
        for norm in [normalize_deal_record(d, kind="BLOCK", symbol=sym, source="NSE_LIVE")]
        if norm
    ]

    hist_res, corp_res = await asyncio.gather(
        nse.fetch_historical_deals(sym, days=180),
        nse.fetch_insider_and_sast(sym),
        return_exceptions=True,
    )

    hist_deals = hist_res if isinstance(hist_res, dict) else {"bulk_deals": [], "block_deals": []}
    corp_deals = corp_res if isinstance(corp_res, dict) else {"insider_deals": [], "sast_deals": []}

    hist_bulk = hist_deals.get("bulk_deals") or []
    hist_block = hist_deals.get("block_deals") or []
    if hist_bulk or hist_block:
        try:
            _merge_deals_into_history(hist_bulk, hist_block)
        except Exception:
            pass

    payload = {
        "symbol": sym,
        "bulk_deals": mark_transfer_pairs(dedupe_deals([*live_bulk, *hist_bulk, *saved_bulk])),
        "block_deals": mark_transfer_pairs(dedupe_deals([*live_block, *hist_block, *saved_block])),
        "insider_deals": dedupe_deals(corp_deals.get("insider_deals") or []),
        "sast_deals": dedupe_deals(corp_deals.get("sast_deals") or []),
        "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
    }
    nse_deals_cache[sym] = (time.monotonic(), payload)
    return payload


@app.get("/api/stocks/{symbol}/deals")
async def get_stock_deals(symbol: str, refresh: bool = False) -> Dict[str, Any]:
    normalized = symbol.strip().upper()
    known_symbols = {stock for cfg in INDICES_CONFIG for stock in cfg["sectors"]}
    if normalized not in known_symbols:
        raise HTTPException(status_code=404, detail="Stock is not part of a supported index.")
    return await _get_cached_symbol_deals(normalized, force=refresh)


MAX_SUGGESTION_SYMBOLS = 120


def _compute_suggestion_rows(
    symbols: List[str],
    dailies: Dict[str, Any],
    nifty_raw: Any,
    snap_stocks: Dict[str, Any],
    sectors: Dict[str, str],
) -> tuple[List[Dict[str, Any]], List[str]]:
    """CPU-bound part of the suggestions endpoint (runs in a thread)."""
    rows: List[Dict[str, Any]] = []
    missing: List[str] = []
    for sym in symbols:
        daily = dailies.get(sym)
        if not daily:
            missing.append(sym)
            continue
        swing = trades_for_symbol(symbol=sym, daily_candles=daily, nifty_candles=nifty_raw)
        snap_row = snap_stocks.get(sym) or {}
        price = snap_row.get("price")
        row = suggestion_row(
            symbol=sym,
            name=snap_row.get("name"),
            sector=sectors.get(sym),
            swing=swing,
            current_price=float(price) if price else None,
            live_price=bool(price),
        )
        if row is not None:
            rows.append(row)
    return rows, missing


@app.get("/api/swing/suggestions")
async def get_swing_suggestions(index: str = "NIFTY 50") -> Dict[str, Any]:
    """Home-page swing suggestions for one index (default VCP strategy).

    Aggregates the per-stock swing engine over every constituent and
    returns only stocks with an actionable suggestion (OPEN or SETUP
    READY). Live risk:reward and trigger distance are measured from the
    current snapshot price, not the previous close.
    """
    norm = index.strip().upper().replace("_", " ")
    if norm == "NIFTY BANK":
        norm = "BANK NIFTY"
    cfg = next((c for c in INDICES_CONFIG if c["key"] == norm), None)
    if cfg is None:
        raise HTTPException(status_code=404, detail="Unknown index.")
    symbols = list(cfg["sectors"].keys())
    if not symbols:
        raise HTTPException(status_code=404, detail=f"No constituents configured for {norm}.")
    if len(symbols) > MAX_SUGGESTION_SYMBOLS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{norm} has {len(symbols)} constituents; suggestions are "
                f"limited to {MAX_SUGGESTION_SYMBOLS} per request."
            ),
        )

    snap = index_snapshots.get(cfg["key"]) or {}
    snap_stocks = {s["symbol"]: s for s in snap.get("stocks", []) if s.get("symbol")}

    # Warm the Nifty cache with the first symbol so the remaining
    # daily fetches reuse it instead of each re-fetching ^NSEI.
    _, first_daily, nifty_raw = await _get_cached_daily_and_nifty(
        symbols[0], include_intraday=False
    )
    rest = await asyncio.gather(
        *[_get_cached_daily_and_nifty(sym, include_intraday=False) for sym in symbols[1:]]
    )
    dailies: Dict[str, Any] = {symbols[0]: first_daily}
    for sym, (_, daily, _) in zip(symbols[1:], rest):
        dailies[sym] = daily

    rows, missing = await asyncio.to_thread(
        _compute_suggestion_rows, symbols, dailies, nifty_raw, snap_stocks, cfg["sectors"]
    )

    return {
        "index": cfg["key"],
        "strategy": CANDIDATE_STRAT,
        "exit": CANDIDATE_EXIT,
        "as_of_ist": datetime.now(IST).isoformat(timespec="seconds"),
        "regime": nifty_regime(nifty_raw),
        "suggestions": sort_suggestions(rows),
        "total_checked": len(symbols),
        "no_setup_count": len(symbols) - len(rows) - len(missing),
        "missing_data": missing,
    }


@app.get("/api/stocks/{symbol}/swing")
async def get_stock_swing(
    symbol: str,
    strat: Optional[str] = None,
    exit: Optional[str] = None,
) -> Dict[str, Any]:
    normalized = symbol.strip().upper()
    known_symbols = {stock for cfg in INDICES_CONFIG for stock in cfg["sectors"]}
    if normalized not in known_symbols:
        raise HTTPException(status_code=404, detail="Stock is not part of a supported index.")
    _, daily_raw, nifty_raw = await _get_cached_daily_and_nifty(normalized, include_intraday=False)
    if not daily_raw:
        raise HTTPException(status_code=502, detail="Daily price history is unavailable for swing analysis.")
    return trades_for_symbol(
        symbol=normalized,
        daily_candles=daily_raw,
        nifty_candles=nifty_raw,
        strat=strat or None,
        exit_mode=exit or None,
    )


@app.get("/api/stocks/{symbol}/analysis")
async def get_stock_analysis(symbol: str) -> Dict[str, Any]:
    global participant_oi_cache
    normalized = symbol.strip().upper()
    known_symbols = {stock for cfg in INDICES_CONFIG for stock in cfg["sectors"]}
    if normalized not in known_symbols:
        raise HTTPException(status_code=404, detail="Stock is not part of a supported index.")

    now_mono = time.monotonic()
    cached_fund = fundamentals_cache.get(normalized)
    fund_fresh = cached_fund[1] if cached_fund and (now_mono - cached_fund[0]) < 1800 else None
    has_fund_cache = fund_fresh is not None

    cached_nse = nse_stock_info_cache.get(normalized)
    nse_fresh = cached_nse[1] if cached_nse and (now_mono - cached_nse[0]) < 300 else None
    has_nse_cache = cached_nse is not None and (now_mono - cached_nse[0]) < 300

    has_poi_cache = participant_oi_cache is not None and (now_mono - participant_oi_cache[0]) < 1800
    poi_fresh = participant_oi_cache[1] if has_poi_cache and participant_oi_cache else None

    async def _noop(val: Any) -> Any:
        return val

    chart_res, fund_res, nse_res, poi_res, deals_res = await asyncio.gather(
        _get_cached_daily_and_nifty(normalized, include_intraday=True),
        _noop(fund_fresh) if has_fund_cache else yahoo.fetch_stock_fundamentals(normalized),
        _noop(nse_fresh) if has_nse_cache else nse.fetch_stock_trade_and_corp_info(normalized),
        _noop(poi_fresh) if has_poi_cache else nse.fetch_latest_participant_oi_summary(),
        _get_cached_symbol_deals(normalized),
        return_exceptions=True,
    )

    if isinstance(chart_res, Exception):
        candles, daily_raw, nifty_raw = None, None, None
    else:
        candles, daily_raw, nifty_raw = chart_res

    fundamentals = None if isinstance(fund_res, Exception) else (fund_res or None)
    if not has_fund_cache and not isinstance(fund_res, Exception) and fundamentals:
        fundamentals_cache[normalized] = (time.monotonic(), fundamentals)
    elif not has_fund_cache and fundamentals is None:
        fundamentals_cache.pop(normalized, None)

    nse_info = {} if isinstance(nse_res, Exception) or not isinstance(nse_res, dict) else nse_res
    if not has_nse_cache and not isinstance(nse_res, Exception):
        nse_stock_info_cache[normalized] = (time.monotonic(), nse_info)

    poi_summary = None if isinstance(poi_res, Exception) else poi_res
    if not has_poi_cache and not isinstance(poi_res, Exception):
        participant_oi_cache = (time.monotonic(), poi_summary)

    ordered_daily = normalize_daily_candles(daily_raw) if daily_raw else []
    stock_snap, sector_snap = _find_stock_and_sector_snapshot(normalized)
    if not stock_snap:
        last_close = float(ordered_daily[-1]["close"]) if ordered_daily else 0.0
        prev_close = float(ordered_daily[-2]["close"]) if len(ordered_daily) >= 2 else last_close
        w52_bars = ordered_daily[-252:] if ordered_daily else []
        stock_snap = {
            "symbol": normalized,
            "sector": _resolve_sector_for_symbol(normalized),
            "price": last_close,
            "prev_close": prev_close,
            "w52_high": max((float(b["high"]) for b in w52_bars), default=last_close),
            "w52_low": min((float(b["low"]) for b in w52_bars), default=last_close),
            "mfm": 0.0,
            "est_flow_cr": 0.0,
        }

    live_price = float(stock_snap.get("price") or 0.0) or None
    support_zones = compute_support_zones(ordered_daily, lookback=252, max_zones=3) if ordered_daily else []
    resistance_zones = compute_resistance_zones(ordered_daily, lookback=252, max_zones=2) if ordered_daily else []
    technical_summary = compute_technical_summary(
        ordered_daily,
        nifty_daily_candles=nifty_raw,
        intraday_candles=candles,
        current_price=live_price,
    )

    symbol_deals = {} if isinstance(deals_res, Exception) or not isinstance(deals_res, dict) else deals_res

    sector_name = str(stock_snap.get("sector") or "")
    peers: List[Dict[str, Any]] = []
    if sector_name:
        seen_peers: set[str] = {normalized}
        for idx_key in ["NIFTY 50", *[cfg["key"] for cfg in INDICES_CONFIG if cfg["key"] != "NIFTY 50"]]:
            idx_snap = index_snapshots.get(idx_key) or {}
            for row in idx_snap.get("stocks") or []:
                p_sym = str(row.get("symbol") or "").upper()
                if p_sym and p_sym not in seen_peers and str(row.get("sector") or "") == sector_name:
                    seen_peers.add(p_sym)
                    peers.append({
                        "symbol": p_sym,
                        "name": row.get("name") or p_sym,
                        "price": row.get("price"),
                        "change_pct": row.get("change_pct"),
                        "est_flow_cr": row.get("est_flow_cr"),
                        "direction": row.get("direction"),
                    })
        peers.sort(key=lambda x: abs(float(x.get("est_flow_cr") or 0.0)), reverse=True)
        peers = peers[:8]

    return build_stock_analysis(
        symbol=normalized,
        stock_snapshot=stock_snap,
        technical_summary=technical_summary,
        support_zones=support_zones,
        resistance_zones=resistance_zones,
        fundamentals=fundamentals,
        nse_info=nse_info,
        sector_snapshot=sector_snap,
        institutional_summary=latest_institutional,
        participant_oi_summary=poi_summary,
        symbol_deals=symbol_deals,
        peers=peers,
    )


@app.get("/api/institutional/summary")
async def get_institutional_summary(refresh: bool = False) -> Dict[str, Any]:
    if refresh:
        return await refresh_institutional_data(force=True)
    hist = _load_fii_dii_history()
    return {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
    }


@app.post("/api/institutional/fii-dii")
async def upsert_fii_dii_day(
    entry: FiiDiiEntryRequest,
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    global latest_institutional
    _authorize_fii_dii_write(authorization)
    hist = _upsert_fii_dii_entry(
        date_str=entry.date.isoformat(),
        fii_buy=entry.fii_buy,
        fii_sell=entry.fii_sell,
        dii_buy=entry.dii_buy,
        dii_sell=entry.dii_sell,
        source="MANUAL",
    )
    latest_institutional = {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
        "updated_at_ist": datetime.now(IST).isoformat(timespec="seconds"),
    }
    return latest_institutional


@app.delete("/api/institutional/fii-dii/{date_str}")
async def delete_fii_dii_day(
    date_str: str,
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    global latest_institutional
    _authorize_fii_dii_write(authorization)
    try:
        iso = _normalize_date(date_str)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    rows = [r for r in _load_fii_dii_history() if r.get("date") != iso]
    hist = _save_fii_dii_history(rows)
    latest_institutional = {
        **latest_institutional,
        "history": hist,
        "totals": _build_fii_dii_totals(hist),
    }
    return latest_institutional


@app.websocket("/ws/flow")
async def ws_flow(websocket: WebSocket) -> None:
    await websocket.accept()
    clients.add(websocket)
    try:
        await websocket.send_json(combined_snapshot_payload())
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        clients.discard(websocket)
