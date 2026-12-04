import React from "react";
import { StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface StockDrawerProps {
  stock: StockFlow | null;
  onClose: () => void;
}

export default function StockDrawer({ stock, onClose }: StockDrawerProps) {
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
              <span
                style={{
                  fontSize: 11,
                  padding: "2px 9px",
                  borderRadius: 999,
                  background: "var(--bg2)",
                  border: "1px solid var(--line)",
                  color: "var(--mute)",
                }}
              >
                {stock.sector}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--mute)", marginTop: 3 }}>{stock.name}</div>
          </div>
          <button type="button" className="ghost" style={{ padding: "5px 12px" }} onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="drawer-body">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="drawer-card">
              <div style={{ fontSize: 12, color: "var(--mute)" }}>Current price</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
                {formatPrice(stock.price)}
              </div>
              <div
                className={stock.change_pct >= 0 ? "up" : "dn"}
                style={{ fontSize: 12, fontWeight: 600, marginTop: 3 }}
              >
                {formatPct(stock.change_pct)} vs {formatPrice(stock.prev_close)}
              </div>
            </div>

            <div className="drawer-card">
              <div style={{ fontSize: 12, color: "var(--mute)" }}>Est. net flow</div>
              <div
                className={isIn ? "up" : "dn"}
                style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}
              >
                {formatCr(stock.est_flow_cr)}
              </div>
              <div style={{ fontSize: 12, color: "var(--mute)", marginTop: 3 }}>
                Turnover {formatCr(stock.traded_value_cr, false)}
              </div>
            </div>
          </div>

          <div className="drawer-card">
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--mute)", marginBottom: 8 }}>
              <span>Day low: <strong style={{ color: "var(--ink)" }}>{formatPrice(stock.day_low)}</strong></span>
              <span>Day high: <strong style={{ color: "var(--ink)" }}>{formatPrice(stock.day_high)}</strong></span>
            </div>
            <div className="track">
              <i
                className={isIn ? "" : "neg"}
                style={{ width: `${posPct}%` }}
              />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--mute)", marginTop: 8 }}>
              <span>52W low: {formatPrice(stock.w52_low)}</span>
              <span>52W high: {formatPrice(stock.w52_high)}</span>
            </div>
          </div>

          <div className="drawer-card">
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>
              Session Volume &amp; Flow Intensity
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 13 }}>
              <div>
                <div style={{ color: "var(--mute)", fontSize: 12 }}>Volume</div>
                <div style={{ fontWeight: 700, marginTop: 2 }}>
                  {stock.volume.toLocaleString("en-IN")}
                </div>
              </div>
              <div>
                <div style={{ color: "var(--mute)", fontSize: 12 }}>Pressure</div>
                <div className={isIn ? "up" : "dn"} style={{ fontWeight: 700, marginTop: 2 }}>
                  {stock.pressure_pct}% {stock.direction}
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
