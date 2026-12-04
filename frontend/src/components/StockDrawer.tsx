import React, { useEffect, useState } from "react";
import { StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface StockDrawerProps {
  stock: StockFlow | null;
  apiBase: string;
  onClose: () => void;
}

export default function StockDrawer({ stock, apiBase, onClose }: StockDrawerProps) {
  const [mcpDetail, setMcpDetail] = useState<Record<string, unknown> | null>(null);
  const [loadingMcp, setLoadingMcp] = useState(false);

  useEffect(() => {
    if (!stock) return;
    let cancelled = false;
    setLoadingMcp(true);
    setMcpDetail(null);
    fetch(`${apiBase}/api/stock/${encodeURIComponent(stock.symbol)}/detail`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setMcpDetail(data);
      })
      .catch(() => {
        if (!cancelled) setMcpDetail({ note: "Could not reach backend detail endpoint." });
      })
      .finally(() => {
        if (!cancelled) setLoadingMcp(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stock?.symbol, apiBase]);

  if (!stock) return null;

  const span = Math.max(stock.day_high - stock.day_low, 0.01);
  const posPct = Math.min(100, Math.max(4, ((stock.price - stock.day_low) / span) * 100));
  const isIn = stock.direction === "INFLOW";

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" aria-label={`${stock.symbol} order-flow details`}>
        <div className="drawer-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 20 }}>{stock.symbol}</h3>
              <span className="pill" style={{ padding: "2px 8px", fontSize: 11 }}>{stock.sector}</span>
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 3 }}>{stock.name}</div>
          </div>
          <button type="button" className="btn" onClick={onClose}>✕</button>
        </div>

        <div className="drawer-body">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="inst-box">
              <div style={{ fontSize: 12, color: "#64748b" }}>Last Traded Price</div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                {formatPrice(stock.price)}
              </div>
              <div className={`mono ${stock.change_pct >= 0 ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 12, fontWeight: 600, marginTop: 3 }}>
                {formatPct(stock.change_pct)} vs {formatPrice(stock.prev_close)}
              </div>
            </div>

            <div className="inst-box">
              <div style={{ fontSize: 12, color: "#64748b" }}>Est. Money Flow</div>
              <div className={`mono ${isIn ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                {formatCr(stock.est_flow_cr)}
              </div>
              <div className="mono" style={{ fontSize: 12, color: "#475569", marginTop: 3 }}>
                Turnover {formatCr(stock.traded_value_cr, false)}
              </div>
            </div>
          </div>

          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#475569", marginBottom: 6 }}>
              <span>Day Low: <strong className="mono">{formatPrice(stock.day_low)}</strong></span>
              <span>Day High: <strong className="mono">{formatPrice(stock.day_high)}</strong></span>
            </div>
            <div className="pressure-track" style={{ height: 10 }}>
              <div className={`pressure-fill ${isIn ? "inflow" : "outflow"}`} style={{ width: `${posPct}%` }} />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#64748b", marginTop: 6 }}>
              <span>52W Low: <span className="mono">{formatPrice(stock.w52_low)}</span></span>
              <span>52W High: <span className="mono">{formatPrice(stock.w52_high)}</span></span>
            </div>
          </div>

          <div className="inst-box" style={{ background: "#ffffff" }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
              INDmoney MCP Live Depth &amp; Candles
            </div>
            {loadingMcp ? (
              <div style={{ fontSize: 12, color: "#64748b" }}>Querying /api/stock/{stock.symbol}/detail...</div>
            ) : mcpDetail && "note" in mcpDetail ? (
              <div style={{ fontSize: 12, color: "#64748b" }}>{String(mcpDetail.note)}</div>
            ) : mcpDetail && "error" in mcpDetail ? (
              <div style={{ fontSize: 12, color: "#be123c" }}>{String(mcpDetail.error)}</div>
            ) : mcpDetail ? (
              <pre className="mono" style={{ margin: 0, fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 260, overflowY: "auto" }}>
                {JSON.stringify(mcpDetail, null, 2)}
              </pre>
            ) : null}
          </div>
        </div>
      </aside>
    </>
  );
}
