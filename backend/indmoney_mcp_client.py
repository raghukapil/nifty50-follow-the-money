"""Bridge to INDmoney MCP (https://mcp.indmoney.com/mcp) using the official MCP Python SDK."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

CACHE_PATH = Path(__file__).parent / "nifty50_instruments_cache.json"


class INDmoneyMCPBridge:
    """
    Wraps INDmoney MCP over Streamable HTTP using your OAuth 2.1 bearer token.
    Set INDMCP_URL (default https://mcp.indmoney.com/mcp) and INDMCP_TOKEN in env.
    """

    def __init__(self) -> None:
        self.server_url = os.getenv("INDMCP_URL", "https://mcp.indmoney.com/mcp")
        self.token = os.getenv("INDMCP_TOKEN", "")
        self._key_cache: Dict[str, str] = {}
        if CACHE_PATH.exists():
            self._key_cache = json.loads(CACHE_PATH.read_text(encoding="utf-8"))

    def is_configured(self) -> bool:
        return bool(self.token)

    async def _call_tool(self, tool_name: str, arguments: Dict[str, Any]) -> Any:
        if not self.token:
            raise RuntimeError("Set INDMCP_TOKEN environment variable to enable live INDmoney MCP enrichment.")
        from mcp import ClientSession
        from mcp.client.streamable_http import streamablehttp_client

        headers = {"Authorization": f"Bearer {self.token}"}
        async with streamablehttp_client(self.server_url, headers=headers) as (read, write, _):
            async with ClientSession(read, write) as session:
                await session.initialize()
                result = await session.call_tool(tool_name, arguments)
                if result.content and hasattr(result.content[0], "text"):
                    return json.loads(result.content[0].text)
                return result.content

    async def resolve_symbol_id(self, symbol: str) -> Optional[str]:
        sym = symbol.upper()
        if sym in self._key_cache:
            return self._key_cache[sym]
        res = await self._call_tool("lookup_ind_keys", {"names": [sym], "filter_type": "IN_STOCKS"})
        if isinstance(res, list) and res and res[0].get("ind_key"):
            self._key_cache[sym] = res[0]["ind_key"]
            CACHE_PATH.write_text(json.dumps(self._key_cache, indent=2), encoding="utf-8")
            return self._key_cache[sym]
        return None

    async def fetch_stock_depth_and_candles(self, symbol: str) -> Dict[str, Any]:
        """Fetch live 5-level NSE bid/ask depth and 5-minute intraday candles on demand."""
        key = await self.resolve_symbol_id(symbol)
        if not key:
            return {"symbol": symbol, "error": "Instrument identifier not resolved"}
        details = await self._call_tool("get_indian_stocks_details", {"ind_keys": [key], "segments": ["depth"]})
        candles = await self._call_tool("get_indian_stocks_ohlc", {"ind_key": key, "interval": "5minute", "lookback": "1d"})
        return {"symbol": symbol, "details": details.get(key, details), "candles": candles}

    async def fetch_most_active_proxy(self, limit: int = 10) -> Any:
        """Fetch live Most Active stocks by traded value as an intraday institutional proxy."""
        return await self._call_tool("get_indian_stocks_movers", {"category": "most-active", "limit": limit})
