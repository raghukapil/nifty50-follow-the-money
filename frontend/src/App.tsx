import React, { useEffect, useMemo, useState } from "react";
import FlowCanvas from "./components/FlowCanvas";
import StockDrawer from "./components/StockDrawer";
import { FlowSnapshot, InstitutionalSummary, StockFlow } from "./types";
import { formatCr, formatPct, formatPrice } from "./utils/format";

const WS_URL = "ws://localhost:8000/ws/flow";
const API_BASE = "http://localhost:8000";

type SortMode = "abs_flow" | "inflow" | "outflow" | "change_pct" | "value";

export default function App() {
  const [snapshot, setSnapshot] = useState<FlowSnapshot | null>(null);
  const [institutional, setInstitutional] = useState<InstitutionalSummary | null>(null);
  const [instTab, setInstTab] = useState<"fii_dii" | "active_proxy">("fii_dii");
  const [selectedSector, setSelectedSector] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortMode, setSortMode] = useState<SortMode>("abs_flow");
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [drawerSymbol, setDrawerSymbol] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryMs = 2000;
    let retryTimer: number | undefined;
    let alive = true;

    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onmessage = (evt) => {
        retryMs = 2000;
        setSnapshot(JSON.parse(evt.data));
      };
      ws.onclose = () => {
        if (!alive) return;
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 1.5, 10000);
      };
    };

    connect();
    fetch(`${API_BASE}/api/snapshot`)
      .then((r) => r.json())
      .then((data: FlowSnapshot) => {
        if (data?.stocks?.length) setSnapshot(data);
      })
      .catch(() => null);

    fetch(`${API_BASE}/api/institutional/summary`)
      .then((r) => r.json())
      .then(setInstitutional)
      .catch(() => null);

    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const stocks = snapshot?.stocks ?? [];
  const allSectors = snapshot?.all_sectors ?? snapshot?.top_sectors ?? [];
  const topSectors = useMemo(() => {
    const base = (snapshot?.top_sectors ?? []).slice(0, 6);
    if (selectedSector === "ALL" || base.some((s) => s.name === selectedSector)) {
      return base;
    }
    const chosen = allSectors.find((s) => s.name === selectedSector);
    return chosen ? [chosen, ...base.slice(0, 5)] : base;
  }, [snapshot?.top_sectors, allSectors, selectedSector]);

  const filteredStocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = stocks.filter((s) => {
      const matchesSector = selectedSector === "ALL" || s.sector === selectedSector;
      const matchesQuery =
        !q ||
        s.symbol.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q);
      return matchesSector && matchesQuery;
    });
    list.sort((a, b) => {
      switch (sortMode) {
        case "inflow":
          return b.est_flow_cr - a.est_flow_cr;
        case "outflow":
          return a.est_flow_cr - b.est_flow_cr;
        case "change_pct":
          return b.change_pct - a.change_pct;
        case "value":
          return b.traded_value_cr - a.traded_value_cr;
        default:
          return Math.abs(b.est_flow_cr) - Math.abs(a.est_flow_cr);
      }
    });
    return list;
  }, [stocks, selectedSector, searchQuery, sortMode]);

  const topActiveByValue = useMemo(
    () => [...stocks].sort((a, b) => b.traded_value_cr - a.traded_value_cr).slice(0, 5),
    [stocks]
  );

  const drawerStock: StockFlow | null = useMemo(
    () => (drawerSymbol ? stocks.find((s) => s.symbol === drawerSymbol) ?? null : null),
    [stocks, drawerSymbol]
  );

  if (!snapshot) {
    return (
      <div className="empty-state">
        Connecting to live Nifty 50 stream (<code>{WS_URL}</code>)...
      </div>
    );
  }

  const buyCount = snapshot.breadth?.buy_pressure ?? 0;
  const sellCount = snapshot.breadth?.sell_pressure ?? 0;
  const netFlow = snapshot.breadth?.net_flow_cr ?? 0;
  const totalCount = snapshot.breadth?.total ?? stocks.length;
  const statusCls =
    snapshot.market_status === "LIVE"
      ? "pill pill-live"
      : snapshot.market_status === "CLOSED"
        ? "pill pill-closed"
        : "pill";

  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand">
            <div className="brand-badge">N50</div>
            <div>
              <h1 className="brand-title">Nifty 50 · Follow the Money</h1>
              <p className="brand-sub">Market → Sectors → Stock Order Flow &amp; Institutional Pulse</p>
            </div>
          </div>

          <div className="header-pills">
            <span className={statusCls}>
              <span className="dot" />
              {snapshot.market_status}
              {snapshot.source ? ` · ${snapshot.source}` : ""}
            </span>
            <div className="pill mono">
              <span className="inflow-text">{buyCount} buy</span>
              <span>·</span>
              <span className="outflow-text">{sellCount} sell</span>
              <span>·</span>
              <span className={netFlow >= 0 ? "inflow-text" : "outflow-text"}>
                Net {formatCr(netFlow)}
              </span>
            </div>
          </div>
        </div>
      </header>

      <main className="app-main">
        {/* Top Institutional Pulse Strip */}
        <section className="card-panel">
          <div className="panel-header">
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="eyebrow">Institutional Pulse</span>
              <span style={{ color: "#cbd5e1" }}>|</span>
              <span style={{ fontSize: 12, color: "#64748b" }}>
                {instTab === "fii_dii"
                  ? "NSE Provisional FII/DII Cash & Large Deals"
                  : "Top Constituents by Traded Value / INDmoney MCP Proxy"}
              </span>
            </div>
            <div className="tab-group">
              <button
                type="button"
                className={`tab-btn ${instTab === "fii_dii" ? "active" : ""}`}
                onClick={() => setInstTab("fii_dii")}
              >
                FII / DII (EOD)
              </button>
              <button
                type="button"
                className={`tab-btn ${instTab === "active_proxy" ? "active" : ""}`}
                onClick={() => setInstTab("active_proxy")}
              >
                Live Active Proxy
              </button>
            </div>
          </div>

          <div className="inst-body">
            {instTab === "fii_dii" ? (
              institutional?.fii_dii_cash?.length ? (
                <div className="inst-grid">
                  {institutional.fii_dii_cash.map((row, idx) => {
                    const net = Number(row.netValue ?? 0);
                    return (
                      <div key={idx} className={`inst-box ${net >= 0 ? "inflow" : "outflow"}`}>
                        <div style={{ fontSize: 12, color: "#475569", fontWeight: 600 }}>
                          {row.category || "Category"}
                        </div>
                        <div className={`mono ${net >= 0 ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                          {formatCr(net)}
                        </div>
                        <div style={{ fontSize: 11, color: "#64748b", marginTop: 3 }}>
                          {row.date || "Latest NSE EOD"}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 12.5, color: "#64748b" }}>
                  NSE FII/DII cash summary is currently unavailable (NSE blocks direct automated polling on some networks).
                </div>
              )
            ) : topActiveByValue.length > 0 ? (
              <div className="inst-grid">
                {topActiveByValue.map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    className="inst-box"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => setDrawerSymbol(s.symbol)}
                  >
                    <div className="node-row">
                      <span style={{ fontWeight: 700, fontSize: 13 }}>{s.symbol}</span>
                      <span className={`mono ${s.change_pct >= 0 ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 12, fontWeight: 600 }}>
                        {formatPct(s.change_pct)}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 12, color: "#475569", marginTop: 4 }}>
                      {formatPrice(s.price)}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>
                      Turnover {formatCr(s.traded_value_cr, false)}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: "#64748b" }}>Waiting for constituent turnover data...</div>
            )}
          </div>
        </section>

        {/* Main Follow the Money Block */}
        <section className="card-panel">
          <div className="panel-header">
            <div>
              <div className="eyebrow">MARKET → SECTORS → STOCK FLOW</div>
              <h2 className="panel-title">Follow the money.</h2>
              <p className="panel-desc">
                Click a sector to filter its constituents. Hover a node to trace paths. Click any stock to inspect depth &amp; range.
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {selectedSector !== "ALL" && (
                <button
                  type="button"
                  className="btn btn-filter"
                  onClick={() => setSelectedSector("ALL")}
                >
                  Filter: {selectedSector} ✕
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => setIsPaused((p) => !p)}
              >
                {isPaused ? "Resume motion" : "Pause motion"}
              </button>
            </div>
          </div>

          {stocks.length === 0 ? (
            <div className="empty-state">
              {snapshot.error || "Waiting for initial Nifty 50 market snapshot from backend..."}
            </div>
          ) : (
            <FlowCanvas
              totalStocks={totalCount}
              buyPressure={buyCount}
              sellPressure={sellCount}
              netFlowCr={netFlow}
              topSectors={topSectors}
              topStocks={filteredStocks.slice(0, 6)}
              selectedSector={selectedSector}
              isPaused={isPaused}
              onSelectSector={setSelectedSector}
              onSelectStock={setDrawerSymbol}
            />
          )}

          <div className="controls-bar">
            <div className="controls-left">
              <input
                type="text"
                className="input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Nifty stocks (e.g. HDFCBANK, TCS)..."
              />
              <select
                className="select"
                value={selectedSector}
                onChange={(e) => setSelectedSector(e.target.value)}
              >
                <option value="ALL">All sectors</option>
                {allSectors.map((sec) => (
                  <option key={sec.name} value={sec.name}>
                    {sec.name} ({sec.stock_count})
                  </option>
                ))}
              </select>
              <select
                className="select"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
              >
                <option value="abs_flow">Strongest money flow</option>
                <option value="inflow">Highest inflow (₹ Cr)</option>
                <option value="outflow">Highest outflow (₹ Cr)</option>
                <option value="change_pct">Top % gainers</option>
                <option value="value">Most active (₹ Cr)</option>
              </select>
            </div>
            <div className="mono" style={{ fontSize: 12, color: "#64748b" }}>
              Showing {filteredStocks.length} of {stocks.length} stocks
            </div>
          </div>
        </section>

        {/* Constituent Stock Cards Grid */}
        <section>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Constituent Order-Flow Cards</h3>
            <span style={{ fontSize: 12, color: "#64748b" }}>Click any card to inspect range &amp; INDmoney MCP depth</span>
          </div>
          <div className="stock-grid">
            {filteredStocks.map((st) => {
              const isIn = st.direction === "INFLOW";
              return (
                <button
                  key={st.symbol}
                  type="button"
                  className="stock-card"
                  onClick={() => setDrawerSymbol(st.symbol)}
                >
                  <div className="node-row">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14, color: "#0f172a" }}>{st.symbol}</div>
                      <div style={{ fontSize: 11.5, color: "#64748b" }}>{st.sector}</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div className="mono" style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>
                        {formatPrice(st.price)}
                      </div>
                      <div className={`mono ${st.change_pct >= 0 ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 12, fontWeight: 600 }}>
                        {formatPct(st.change_pct)}
                      </div>
                    </div>
                  </div>
                  <div className="node-row mono" style={{ marginTop: 10, fontSize: 11 }}>
                    <span className={`badge ${isIn ? "inflow" : "outflow"}`}>{formatCr(st.est_flow_cr)}</span>
                    <span style={{ color: "#64748b" }}>Val {formatCr(st.traded_value_cr, false)}</span>
                  </div>
                  <div className="pressure-track">
                    <div
                      className={`pressure-fill ${isIn ? "inflow" : "outflow"}`}
                      style={{ width: `${st.pressure_pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </main>

      <StockDrawer
        stock={drawerStock}
        apiBase={API_BASE}
        onClose={() => setDrawerSymbol(null)}
      />
    </>
  );
}
