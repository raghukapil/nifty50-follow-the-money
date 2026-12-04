import React, { useEffect, useMemo, useState } from "react";
import FlowField from "./components/FlowField";
import StockDrawer from "./components/StockDrawer";
import { FlowSnapshot, IndexKey, IndexMeta, InstitutionalSummary, StockFlow } from "./types";
import { formatCr, formatPct, formatPrice } from "./utils/format";

const WS_URL = "ws://localhost:8000/ws/flow";
const API_BASE = "http://localhost:8000";

const DEFAULT_INDICES: IndexMeta[] = [
  { key: "NIFTY 50", label: "Nifty 50" },
  { key: "BANK NIFTY", label: "Bank Nifty" },
];

type NavTab = "flows" | "explorer" | "sectors" | "institutional" | "watchlist";
type SortMode = "abs_flow" | "inflow" | "outflow" | "change_pct" | "value";

export default function App() {
  const [payload, setPayload] = useState<FlowSnapshot | null>(null);
  const [institutional, setInstitutional] = useState<InstitutionalSummary | null>(null);
  const [activeNav, setActiveNav] = useState<NavTab>("flows");
  const [selectedIndex, setSelectedIndex] = useState<IndexKey>("NIFTY 50");
  const [timeframe, setTimeframe] = useState<string>("Today");
  const [selectedSector, setSelectedSector] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortMode, setSortMode] = useState<SortMode>("abs_flow");
  const [drawerSymbol, setDrawerSymbol] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("nifty50_watchlist");
      return saved ? JSON.parse(saved) : ["HDFCBANK", "RELIANCE", "TCS", "INFY"];
    } catch {
      return ["HDFCBANK", "RELIANCE", "TCS", "INFY"];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("nifty50_watchlist", JSON.stringify(watchlist));
    } catch {
      // ignore storage errors
    }
  }, [watchlist]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryMs = 2000;
    let retryTimer: number | undefined;
    let alive = true;

    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onmessage = (evt) => {
        retryMs = 2000;
        setPayload(JSON.parse(evt.data));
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
        if (data?.stocks?.length || data?.indices) setPayload(data);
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

  const availableIndices: IndexMeta[] = useMemo(() => {
    if (payload?.available_indices?.length) {
      return payload.available_indices;
    }
    if (payload?.indices) {
      return Object.keys(payload.indices).map((k) => ({ key: k, label: k }));
    }
    return DEFAULT_INDICES;
  }, [payload]);

  const snapshot: FlowSnapshot | null = useMemo(() => {
    if (!payload) return null;
    if (payload.indices?.[selectedIndex]) {
      return payload.indices[selectedIndex] ?? null;
    }
    return selectedIndex === "NIFTY 50" ? payload : null;
  }, [payload, selectedIndex]);

  const handleSelectIndex = (idx: IndexKey) => {
    setSelectedIndex(idx);
    setSelectedSector("ALL");
    setDrawerSymbol(null);
  };

  const stocks = snapshot?.stocks ?? [];
  const allSectors = snapshot?.all_sectors ?? snapshot?.top_sectors ?? [];

  const filteredStocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = stocks.filter((s) => {
      const matchesSector = selectedSector === "ALL" || s.sector === selectedSector;
      const matchesWatch = activeNav !== "watchlist" || watchlist.includes(s.symbol);
      const matchesQuery =
        !q ||
        s.symbol.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.sector.toLowerCase().includes(q);
      return matchesSector && matchesWatch && matchesQuery;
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
  }, [stocks, selectedSector, searchQuery, sortMode, activeNav, watchlist]);

  const drawerStock: StockFlow | null = useMemo(
    () => (drawerSymbol ? stocks.find((s) => s.symbol === drawerSymbol) ?? null : null),
    [stocks, drawerSymbol]
  );

  const toggleWatch = (symbol: string) => {
    setWatchlist((prev) =>
      prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol]
    );
  };

  const buyCount = snapshot?.breadth?.buy_pressure ?? 0;
  const sellCount = snapshot?.breadth?.sell_pressure ?? 0;
  const totalCount = snapshot?.breadth?.total ?? stocks.length;
  const netFlow = snapshot?.breadth?.net_flow_cr ?? 0;
  const buyPct = totalCount > 0 ? ((buyCount / totalCount) * 100).toFixed(1) : "0.0";
  const positiveSectorsCount = allSectors.filter((s) => s.net_flow_cr >= 0).length;
  const mostActiveSector = allSectors[0];
  const topLeaders = useMemo(
    () => [...stocks].sort((a, b) => Math.abs(b.est_flow_cr) - Math.abs(a.est_flow_cr)).slice(0, 5),
    [stocks]
  );

  const updatedTimeLabel = snapshot?.updated_at_ist
    ? snapshot.updated_at_ist.slice(11, 19) + " IST"
    : "Connecting…";
  const todayLabel = new Date()
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
    .toUpperCase();

  return (
    <div className="layout">
      {/* Left Navigation Rail */}
      <aside className="rail">
        <div className="logo">
          <div className="logo-icon">↗</div>
          <div>
            current
            <small>MARKET JOURNAL</small>
          </div>
        </div>

        <div className="rail-label">Workspace</div>
        <nav className="nav">
          <button
            type="button"
            className={activeNav === "flows" ? "active" : ""}
            onClick={() => setActiveNav("flows")}
          >
            <span className="nav-icon">◉</span>
            <span>Market flows</span>
          </button>
          <button
            type="button"
            className={activeNav === "explorer" ? "active" : ""}
            onClick={() => setActiveNav("explorer")}
          >
            <span className="nav-icon">⌁</span>
            <span>Stock explorer</span>
          </button>
          <button
            type="button"
            className={activeNav === "sectors" ? "active" : ""}
            onClick={() => setActiveNav("sectors")}
          >
            <span className="nav-icon">▦</span>
            <span>Sector map</span>
          </button>
          <button
            type="button"
            className={activeNav === "institutional" ? "active" : ""}
            onClick={() => setActiveNav("institutional")}
          >
            <span className="nav-icon">◷</span>
            <span>Institutional</span>
          </button>
        </nav>

        <div className="rail-label">Your market</div>
        <nav className="nav">
          <button
            type="button"
            className={activeNav === "watchlist" ? "active" : ""}
            onClick={() => setActiveNav("watchlist")}
          >
            <span className="nav-icon">＋</span>
            <span>Watchlist ({watchlist.length})</span>
          </button>
        </nav>

        <div className="rail-note">
          <strong>Reading the current</strong>
          Flow shows traded value direction and intensity. Use it alongside price action and volume.
        </div>
      </aside>

      {/* Main Content */}
      <main className="main">
        <header className="topline">
          <div className="market-tag">
            <i className={`live ${snapshot?.market_status === "LIVE" ? "" : "closed"}`} />
            <span>INDIA · NSE</span>
            <span>/</span>
            <span>
              {snapshot?.market_status === "LIVE"
                ? "MARKET OPEN"
                : snapshot?.market_status || "INITIALIZING"}
              {snapshot?.source ? ` · ${snapshot.source}` : ""}
            </span>
          </div>
          <div className="top-right">
            <span>
              LAST UPDATED <b>{updatedTimeLabel}</b>
            </span>
            <b>{todayLabel}</b>
          </div>
        </header>

        <section className="hero">
          <div>
            <div className="kicker">THE MARKET, IN MOTION &nbsp;/&nbsp; 01</div>
            <h1>
              Capital always
              <br />
              leaves a <em>current.</em>
            </h1>
            <p>
              Track the push and pull of money across major NSE India indices, sectors, and individual stocks.
            </p>
          </div>
          <div className="date-control" title="Intraday live stream reflects today's session">
            {["Today", "5 days", "1 month", "3 months"].map((tf) => (
              <button
                key={tf}
                type="button"
                className={timeframe === tf ? "active" : ""}
                onClick={() => setTimeframe(tf)}
              >
                {tf}
              </button>
            ))}
          </div>
        </section>

        {/* Overview Strip */}
        <section className="overview">
          <article className="metric primary">
            <div className="metric-label">{selectedIndex} · INDEX</div>
            <div className="metric-main">
              {snapshot?.index ? (
                <>
                  <span
                    className={`metric-value mono ${
                      snapshot.index.change >= 0 ? "pos-dark" : "neg-dark"
                    }`}
                  >
                    {snapshot.index.price.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                  <span
                    className={`metric-delta mono ${
                      snapshot.index.change >= 0 ? "pos-dark" : "neg-dark"
                    }`}
                  >
                    {snapshot.index.change >= 0 ? "+" : ""}
                    {snapshot.index.change.toFixed(2)} ({formatPct(snapshot.index.change_pct)})
                  </span>
                </>
              ) : (
                <span className="metric-value mono">—</span>
              )}
            </div>
            <div className="metric-note">
              {snapshot?.index
                ? `Prev close ${snapshot.index.prev_close.toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`
                : `Waiting for ${selectedIndex} index quote`}
            </div>
          </article>

          <article className="metric">
            <div className="metric-label">{selectedIndex} · NET FLOW</div>
            <div className="metric-main">
              <span
                className={`metric-value mono ${
                  netFlow >= 0 ? "pos-light" : "neg-light"
                }`}
              >
                {formatCr(netFlow)}
              </span>
              <span className={`metric-delta ${netFlow >= 0 ? "pos-light" : "neg-light"}`}>
                {buyCount} buy · {sellCount} sell
              </span>
            </div>
            <div className="metric-note">
              {totalCount} constituents tracked · {timeframe}
              {timeframe !== "Today" ? " (live feed shows intraday session)" : ""}
            </div>
          </article>

          <article className="metric">
            <div className="metric-label">BUY / SELL BALANCE</div>
            <div className="metric-main">
              <span className="metric-value mono">{buyPct}%</span>
              <span className={`metric-delta ${Number(buyPct) >= 50 ? "" : "neg"}`}>
                Buy side
              </span>
            </div>
            <div className="metric-note">
              {positiveSectorsCount} of {allSectors.length} sectors with positive net flow
            </div>
          </article>

          <article className="metric">
            <div className="metric-label">MOST ACTIVE SECTOR</div>
            <div className="metric-main">
              <span className="metric-value">
                {mostActiveSector ? mostActiveSector.name : "—"}
              </span>
              <span
                className={`metric-delta mono ${
                  (mostActiveSector?.net_flow_cr ?? 0) >= 0 ? "" : "neg"
                }`}
              >
                {mostActiveSector ? formatCr(mostActiveSector.net_flow_cr) : ""}
              </span>
            </div>
            <div className="metric-note">
              {mostActiveSector
                ? `${mostActiveSector.stock_count} stocks · ${formatPct(mostActiveSector.avg_change_pct)} avg`
                : "Waiting for sector snapshot"}
            </div>
          </article>
        </section>

        {!snapshot || stocks.length === 0 ? (
          <section className="box empty-state">
            {snapshot?.error || `Connecting to live ${selectedIndex} stream (${WS_URL})...`}
          </section>
        ) : (
          <>
            {activeNav === "flows" && (
              <>
                <FlowField
                  selectedIndex={selectedIndex}
                  availableIndices={availableIndices}
                  marketStatus={snapshot.market_status}
                  totalStocks={totalCount}
                  buyPressure={buyCount}
                  sellPressure={sellCount}
                  netFlowCr={netFlow}
                  sectors={allSectors}
                  stocks={filteredStocks}
                  allStocks={stocks}
                  selectedSector={selectedSector}
                  onSelectIndex={handleSelectIndex}
                  onSelectSector={setSelectedSector}
                  onSelectStock={setDrawerSymbol}
                />

                <div className="below">
                  {/* Sector Temperature Heatmap */}
                  <section className="box">
                    <div className="box-head">
                      <h2>Sector temperature</h2>
                      <span>Daily change · tap a tile to filter</span>
                    </div>
                    <div className="heatmap">
                      {allSectors.slice(0, 8).map((sec) => {
                        const isNeg = sec.avg_change_pct < 0;
                        const isStrongPos = sec.avg_change_pct >= 1;
                        const isChosen = selectedSector === sec.name;
                        return (
                          <button
                            key={sec.name}
                            type="button"
                            className={`heat ${isNeg ? "neg" : isStrongPos ? "strong-pos" : ""} ${isChosen ? "chosen" : ""}`}
                            onClick={() =>
                              setSelectedSector(isChosen ? "ALL" : sec.name)
                            }
                          >
                            <strong>{sec.name}</strong>
                            <span>
                              {formatPct(sec.avg_change_pct)} · {formatCr(sec.net_flow_cr).replace(" Cr", "")}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {/* Where the Current is Strongest */}
                  <section className="box">
                    <div className="box-head">
                      <h2>Where the current is strongest</h2>
                      <span>Ranked by net flow</span>
                    </div>
                    <div className="leaders">
                      {topLeaders.map((st, idx) => {
                        const isIn = st.est_flow_cr >= 0;
                        return (
                          <button
                            key={st.symbol}
                            type="button"
                            className="leader"
                            onClick={() => setDrawerSymbol(st.symbol)}
                          >
                            <span className="rank">0{idx + 1}</span>
                            <div>
                              <div className="leader-name">
                                {st.symbol} ·{" "}
                                <span className="mono" style={{ fontWeight: 500 }}>
                                  {formatPrice(st.price)}
                                </span>
                              </div>
                              <div className="leader-sub">
                                {st.sector} · {formatPct(st.change_pct)} today
                              </div>
                            </div>
                            <div className={`leader-val ${isIn ? "inflow" : "outflow"}`}>
                              {formatCr(st.est_flow_cr)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                </div>
              </>
            )}

            {activeNav === "sectors" && (
              <section className="box">
                <div className="box-head">
                  <h2>All {selectedIndex} sectors</h2>
                  <span>Tap a sector to inspect its constituents below</span>
                </div>
                <div className="heatmap" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
                  {allSectors.map((sec) => {
                    const isNeg = sec.avg_change_pct < 0;
                    const isChosen = selectedSector === sec.name;
                    return (
                      <button
                        key={sec.name}
                        type="button"
                        className={`heat ${isNeg ? "neg" : ""} ${isChosen ? "chosen" : ""}`}
                        onClick={() => setSelectedSector(isChosen ? "ALL" : sec.name)}
                      >
                        <strong>
                          {sec.name} ({sec.stock_count})
                        </strong>
                        <span>
                          {formatPct(sec.avg_change_pct)} · {formatCr(sec.net_flow_cr)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {activeNav === "institutional" && (
              <section className="box">
                <div className="box-head">
                  <h2>Institutional Pulse (NSE EOD)</h2>
                  <span>{institutional?.updated_at_ist || "Provisional EOD & proxy"}</span>
                </div>
                {institutional?.fii_dii_cash?.length ? (
                  <div className="constituents-grid" style={{ marginTop: 0 }}>
                    {institutional.fii_dii_cash.map((row, idx) => {
                      const net = Number(row.netValue ?? 0);
                      return (
                        <div key={idx} className="const-card">
                          <div className="const-top">
                            <span className="const-sym">{row.category || "Category"}</span>
                            <span className={`const-price ${net >= 0 ? "inflow" : "outflow"}`}>
                              {formatCr(net)}
                            </span>
                          </div>
                          <div className="const-mid">{row.date || "Latest NSE EOD"}</div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p style={{ color: "var(--soft)", fontSize: 12, margin: 0 }}>
                    NSE FII/DII EOD feed is currently unavailable from this network. Below are the top constituents by live traded turnover as an intraday institutional proxy:
                  </p>
                )}
              </section>
            )}

            {/* Search & Filters */}
            <div className="searchline">
              <input
                className="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search index constituents…"
                aria-label="Search index constituents"
              />
              <select
                className="select-pill"
                value={selectedSector}
                onChange={(e) => setSelectedSector(e.target.value)}
                aria-label="Filter by sector"
              >
                <option value="ALL">All sectors</option>
                {allSectors.map((sec) => (
                  <option key={sec.name} value={sec.name}>
                    {sec.name} ({sec.stock_count})
                  </option>
                ))}
              </select>
              <select
                className="select-pill"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Sort constituents"
              >
                <option value="abs_flow">Strongest flow</option>
                <option value="inflow">Highest inflow</option>
                <option value="outflow">Highest outflow</option>
                <option value="change_pct">Top % gainers</option>
                <option value="value">Most active (₹ Cr)</option>
              </select>
              <span className="search-count">
                {filteredStocks.length} of {stocks.length} constituents in view
              </span>
            </div>

            {/* Constituents Cards with Current Price */}
            <section className="constituents-grid">
              {filteredStocks.map((st) => {
                const isIn = st.direction === "INFLOW";
                return (
                  <button
                    key={st.symbol}
                    type="button"
                    className="const-card"
                    onClick={() => setDrawerSymbol(st.symbol)}
                  >
                    <div className="const-top">
                      <span className="const-sym">{st.symbol}</span>
                      <span className="const-price">{formatPrice(st.price)}</span>
                    </div>
                    <div className="const-mid">
                      <span>{st.sector}</span>
                      <span className={`mono ${st.change_pct >= 0 ? "inflow" : "outflow"}`}>
                        {formatPct(st.change_pct)}
                      </span>
                    </div>
                    <div className="const-bot">
                      <span className={isIn ? "inflow" : "outflow"}>
                        {formatCr(st.est_flow_cr)}
                      </span>
                      <span style={{ color: "var(--soft)" }}>
                        Val {formatCr(st.traded_value_cr, false)}
                      </span>
                    </div>
                    <div className="bar" style={{ marginTop: 7 }}>
                      <i
                        style={{
                          width: `${st.pressure_pct}%`,
                          background: isIn ? "var(--green)" : "var(--red)",
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </section>
          </>
        )}

        <div className="disclaimer">
          Live quotes via {snapshot?.source || "backend stream"} · click any stock to inspect range and flow metrics
        </div>
      </main>

      <StockDrawer
        stock={drawerStock}
        isWatched={drawerStock ? watchlist.includes(drawerStock.symbol) : false}
        onToggleWatch={toggleWatch}
        onClose={() => setDrawerSymbol(null)}
      />
    </div>
  );
}
