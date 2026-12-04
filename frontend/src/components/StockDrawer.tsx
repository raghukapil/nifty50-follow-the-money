import React from "react";
import { StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface StockDrawerProps {
  stock: StockFlow | null;
  isWatched: boolean;
  onToggleWatch: (symbol: string) => void;
  onClose: () => void;
}

export default function StockDrawer({
  stock,
  isWatched,
  onToggleWatch,
  onClose,
}: StockDrawerProps) {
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
              <h3 style={{ margin: 0, fontSize: 19 }}>{stock.symbol}</h3>
              <span
                className="mono"
                style={{
                  fontSize: 10,
                  padding: "2px 7px",
                  borderRadius: 4,
                  background: "var(--paper)",
                  border: "1px solid var(--line)",
                }}
              >
                {stock.sector}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: "var(--soft)", marginTop: 3 }}>{stock.name}</div>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="pill-btn"
              onClick={() => onToggleWatch(stock.symbol)}
            >
              {isWatched ? "★ Watching" : "+ Watch"}
            </button>
            <button type="button" className="pill-btn" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="drawer-body">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="drawer-card">
              <div style={{ fontSize: 10, color: "var(--soft)" }}>CURRENT PRICE</div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                {formatPrice(stock.price)}
              </div>
              <div
                className={`mono ${stock.change_pct >= 0 ? "inflow" : "outflow"}`}
                style={{ fontSize: 11, fontWeight: 600, marginTop: 3 }}
              >
                {formatPct(stock.change_pct)} vs {formatPrice(stock.prev_close)}
              </div>
            </div>

            <div className="drawer-card">
              <div style={{ fontSize: 10, color: "var(--soft)" }}>EST. MONEY FLOW</div>
              <div
                className={`mono ${isIn ? "inflow" : "outflow"}`}
                style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}
              >
                {formatCr(stock.est_flow_cr)}
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--soft)", marginTop: 3 }}>
                Turnover {formatCr(stock.traded_value_cr, false)}
              </div>
            </div>
          </div>

          <div className="drawer-card">
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--soft)", marginBottom: 6 }}>
              <span>Day Low: <strong className="mono" style={{ color: "var(--ink)" }}>{formatPrice(stock.day_low)}</strong></span>
              <span>Day High: <strong className="mono" style={{ color: "var(--ink)" }}>{formatPrice(stock.day_high)}</strong></span>
            </div>
            <div className="bar" style={{ height: 6 }}>
              <i
                style={{
                  width: `${posPct}%`,
                  background: isIn ? "var(--green)" : "var(--red)",
                }}
              />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--soft)", marginTop: 7 }}>
              <span>52W Low: <span className="mono">{formatPrice(stock.w52_low)}</span></span>
              <span>52W High: <span className="mono">{formatPrice(stock.w52_high)}</span></span>
            </div>
          </div>

          <div className="drawer-card">
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 10 }}>
              Session Volume &amp; Flow Intensity
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 11 }}>
              <div>
                <div style={{ color: "var(--soft)" }}>Volume</div>
                <div className="mono" style={{ fontWeight: 700, marginTop: 2 }}>
                  {stock.volume.toLocaleString("en-IN")}
                </div>
              </div>
              <div>
                <div style={{ color: "var(--soft)" }}>Pressure</div>
                <div className={`mono ${isIn ? "inflow" : "outflow"}`} style={{ fontWeight: 700, marginTop: 2 }}>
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
