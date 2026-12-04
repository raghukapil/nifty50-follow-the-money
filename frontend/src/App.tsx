import React, { useCallback, useEffect, useMemo, useState } from "react";
import FlowField from "./components/FlowField";
import StockDrawer from "./components/StockDrawer";
import { FlowSnapshot, IndexKey, IndexMeta, InstitutionalSummary, StockFlow } from "./types";
import { formatCr, formatPct } from "./utils/format";

const API_BASE = (import.meta.env.VITE_API_BASE || "http://localhost:8000").replace(/\/+$/, "");
const WS_URL =
  import.meta.env.VITE_WS_URL ||
  `${API_BASE.replace(/^http/, "ws")}/ws/flow`;

const DEFAULT_INDICES: IndexMeta[] = [
  { key: "NIFTY 50", label: "Nifty 50" },
  { key: "BANK NIFTY", label: "Bank Nifty" },
];

const TIMEFRAMES = [
  { key: "today", label: "Today" },
  { key: "5d", label: "5 days" },
  { key: "1m", label: "1 month" },
  { key: "3m", label: "3 months" },
] as const;

type TimeframeKey = (typeof TIMEFRAMES)[number]["key"];

function symbolHue(sym: string): number {
  return [...sym].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7) % 360;
}

function fmtPlainCr(val: number): string {
  return `₹${Number(val || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} Cr`;
}

export default function App() {
  const [payload, setPayload] = useState<FlowSnapshot | null>(null);
  const [rangeSnapshot, setRangeSnapshot] = useState<FlowSnapshot | null>(null);
  const [loadingRange, setLoadingRange] = useState<boolean>(false);
  const [institutional, setInstitutional] = useState<InstitutionalSummary | null>(null);
  const [loadingInst, setLoadingInst] = useState<boolean>(false);
  const [showLogForm, setShowLogForm] = useState<boolean>(false);
  const [logDate, setLogDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [fiiBuyInput, setFiiBuyInput] = useState<string>("");
  const [fiiSellInput, setFiiSellInput] = useState<string>("");
  const [diiBuyInput, setDiiBuyInput] = useState<string>("");
  const [diiSellInput, setDiiSellInput] = useState<string>("");
  const [savingInst, setSavingInst] = useState<boolean>(false);

  const [selectedIndex, setSelectedIndex] = useState<IndexKey>("NIFTY 50");
  const [timeframe, setTimeframe] = useState<TimeframeKey>("today");
  const [focusSector, setFocusSector] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(true);
  const [replayNonce, setReplayNonce] = useState<number>(0);

  const fetchInstitutional = useCallback((forceRefresh = false) => {
    setLoadingInst(true);
    const url = `${API_BASE}/api/institutional/summary${forceRefresh ? "?refresh=true" : ""}`;
    fetch(url)
      .then((r) => r.json())
      .then((data: InstitutionalSummary) => setInstitutional(data))
      .catch(() => null)
      .finally(() => setLoadingInst(false));
  }, []);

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

    fetchInstitutional(false);

    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [fetchInstitutional]);

  // Fetch 5d / 1m / 3m flow snapshots from backend whenever timeframe != "today"
  useEffect(() => {
    if (timeframe === "today") {
      setRangeSnapshot(null);
      setLoadingRange(false);
      return;
    }
    let cancelled = false;
    setLoadingRange(true);
    fetch(
      `${API_BASE}/api/snapshot?index=${encodeURIComponent(selectedIndex)}&range=${encodeURIComponent(timeframe)}`
    )
      .then((r) => r.json())
      .then((data: FlowSnapshot) => {
        if (!cancelled) setRangeSnapshot(data);
      })
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setLoadingRange(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedIndex, timeframe]);

  const availableIndices: IndexMeta[] = useMemo(() => {
    if (payload?.available_indices?.length) {
      return payload.available_indices;
    }
    if (payload?.indices) {
      return Object.keys(payload.indices).map((k) => ({ key: k, label: k }));
    }
    return DEFAULT_INDICES;
  }, [payload]);

  const todaySnapshot: FlowSnapshot | null = useMemo(() => {
    if (!payload) return null;
    if (payload.indices?.[selectedIndex]) {
      return payload.indices[selectedIndex] ?? null;
    }
    return selectedIndex === "NIFTY 50" ? payload : null;
  }, [payload, selectedIndex]);

  const snapshot: FlowSnapshot | null =
    timeframe === "today" ? todaySnapshot : rangeSnapshot ?? todaySnapshot;

  const isMarketLive = todaySnapshot?.market_status === "LIVE";

  useEffect(() => {
    setIsPaused(!isMarketLive);
  }, [isMarketLive]);

  const stocks = snapshot?.stocks ?? [];
  const allSectors = snapshot?.all_sectors ?? snapshot?.top_sectors ?? [];

  const sortedSectors = useMemo(
    () => [...allSectors].sort((a, b) => b.net_flow_cr - a.net_flow_cr),
    [allSectors]
  );

  const topSectorLabel = sortedSectors[0]?.name || selectedIndex;
  const activeTimeframeLabel =
    TIMEFRAMES.find((t) => t.key === timeframe)?.label ?? "Today";

  const visibleTileStocks = useMemo(() => {
    const list = focusSector
      ? stocks.filter((s) => s.sector === focusSector)
      : [...stocks];
    return list.sort((a, b) => b.est_flow_cr - a.est_flow_cr);
  }, [stocks, focusSector]);

  const topTurnoverProxy = useMemo(
    () => [...stocks].sort((a, b) => b.traded_value_cr - a.traded_value_cr).slice(0, 4),
    [stocks]
  );

  const selectedIndexMeta =
    availableIndices.find((i) => i.key === selectedIndex) ?? {
      key: selectedIndex,
      label: selectedIndex,
    };

  const handleSelectIndex = (idx: IndexKey) => {
    setSelectedIndex(idx);
    setFocusSector(null);
    setSelectedSymbol(null);
    setDrawerOpen(false);
  };

  const handleToggleSector = useCallback((sector: string) => {
    setFocusSector((prev) => (prev === sector ? null : sector));
    setSelectedSymbol(null);
  }, []);

  const handleToggleStock = useCallback((symbol: string) => {
    setSelectedSymbol((prev) => (prev === symbol ? null : symbol));
  }, []);

  const handleTileClick = (symbol: string) => {
    setSelectedSymbol(symbol);
    setDrawerOpen(true);
  };

  const drawerStock: StockFlow | null = useMemo(
    () =>
      drawerOpen && selectedSymbol
        ? stocks.find((s) => s.symbol === selectedSymbol) ?? null
        : null,
    [drawerOpen, selectedSymbol, stocks]
  );

  const buyCount = snapshot?.breadth?.buy_pressure ?? 0;
  const sellCount = snapshot?.breadth?.sell_pressure ?? 0;
  const totalCount = snapshot?.breadth?.total ?? stocks.length;
  const netFlow = snapshot?.breadth?.net_flow_cr ?? 0;
  const buyShare = totalCount > 0 ? Math.round((buyCount / totalCount) * 100) : 0;

  const maxSecAbs = useMemo(
    () => Math.max(...sortedSectors.map((s) => Math.abs(s.net_flow_cr)), 1),
    [sortedSectors]
  );
  const maxStockAbs = useMemo(
    () => Math.max(...stocks.map((s) => Math.abs(s.est_flow_cr)), 1),
    [stocks]
  );

  const fiiDiiHistory = institutional?.history ?? [];
  const latestDayInst = fiiDiiHistory[0] ?? null;
  const instTotals = institutional?.totals ?? null;

  const handleSaveFiiDii = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingInst(true);
    try {
      const resp = await fetch(`${API_BASE}/api/institutional/fii-dii`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: logDate,
          fii_buy: Number(fiiBuyInput) || 0,
          fii_sell: Number(fiiSellInput) || 0,
          dii_buy: Number(diiBuyInput) || 0,
          dii_sell: Number(diiSellInput) || 0,
        }),
      });
      if (resp.ok) {
        const updated: InstitutionalSummary = await resp.json();
        setInstitutional(updated);
        setShowLogForm(false);
        setFiiBuyInput("");
        setFiiSellInput("");
        setDiiBuyInput("");
        setDiiSellInput("");
      }
    } finally {
      setSavingInst(false);
    }
  };

  const handleDeleteFiiDii = async (dateStr: string) => {
    const resp = await fetch(
      `${API_BASE}/api/institutional/fii-dii/${encodeURIComponent(dateStr)}`,
      { method: "DELETE" }
    );
    if (resp.ok) {
      const updated: InstitutionalSummary = await resp.json();
      setInstitutional(updated);
    }
  };

  const updatedLabel = useMemo(() => {
    if (!snapshot?.updated_at_ist) return "connecting…";
    const d = new Date(snapshot.updated_at_ist);
    if (Number.isNaN(d.getTime())) return snapshot.updated_at_ist;
    return (
      d.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }) + " IST"
    );
  }, [snapshot?.updated_at_ist]);

  return (
    <div className="wrap">
      <header>
        <div className="brand">
          <i />
          current
        </div>
        <div className="status">
          <b className={isMarketLive ? "is-live" : ""}>
            {isMarketLive ? "Market live" : "Market closed"}
          </b>{" "}
          – last updated {updatedLabel}
        </div>
      </header>

      <h1>
        {topSectorLabel} is drawing the most money{" "}
        <span>{activeTimeframeLabel.toLowerCase()}</span>
      </h1>
      <p className="sub">
        Every line is money moving through the index you pick – from the index, into sectors, down to single stocks.
      </p>

      <div className="bar">
        <div className="lft">
          <select
            className="ghost"
            value={selectedIndex}
            onChange={(e) => handleSelectIndex(e.target.value)}
            aria-label="Index"
          >
            {availableIndices.map((idx) => (
              <option key={idx.key} value={idx.key}>
                {idx.label}
              </option>
            ))}
          </select>

          <div className="seg" role="group" aria-label="Time range">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.key}
                type="button"
                aria-pressed={timeframe === tf.key}
                onClick={() => setTimeframe(tf.key)}
              >
                {tf.label}
              </button>
            ))}
          </div>
          {loadingRange && (
            <span style={{ fontSize: 12.5, color: "var(--mute)" }}>
              Loading {activeTimeframeLabel.toLowerCase()} flow…
            </span>
          )}
        </div>

        <div className="rgt">
          <button
            type="button"
            className="ghost"
            onClick={() => setIsPaused((p) => !p)}
          >
            {isPaused ? "Resume flow" : "Pause flow"}
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => setReplayNonce((n) => n + 1)}
          >
            Replay the session
          </button>
        </div>
      </div>

      {/* 3-Card Stats Row */}
      <div className="stats">
        <div className="stat">
          <small>{selectedIndexMeta.label}</small>
          <strong>
            {snapshot?.index
              ? snapshot.index.price.toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })
              : "—"}
          </strong>
          <small
            className={
              snapshot?.index
                ? snapshot.index.change >= 0
                  ? "up"
                  : "dn"
                : ""
            }
          >
            {snapshot?.index
              ? `${snapshot.index.change >= 0 ? "+" : ""}${snapshot.index.change.toFixed(
                  2
                )} (${formatPct(snapshot.index.change_pct)}) ${activeTimeframeLabel.toLowerCase()}`
              : "Waiting for index quote"}
          </small>
        </div>

        <div className="stat">
          <small>Net flow ({activeTimeframeLabel.toLowerCase()})</small>
          <strong className={netFlow >= 0 ? "up" : "dn"}>
            {formatCr(netFlow)}
          </strong>
          <small>
            {buyCount} stocks buying, {sellCount} selling
          </small>
        </div>

        <div className="stat">
          <small>Buy-side share</small>
          <strong>{buyShare}%</strong>
          <div className="split">
            <i style={{ width: `${buyShare}%` }} />
          </div>
        </div>
      </div>

      {!snapshot || stocks.length === 0 ? (
        <div className="card empty-state">
          {snapshot?.error || `Connecting to live ${selectedIndexMeta.label} stream (${WS_URL})...`}
        </div>
      ) : (
        <>
          <FlowField
            indexLabel={selectedIndexMeta.label}
            sectors={sortedSectors}
            stocks={stocks}
            focusSector={focusSector}
            selectedSymbol={selectedSymbol}
            isPaused={isPaused}
            replayNonce={replayNonce}
            onToggleSector={handleToggleSector}
            onToggleStock={handleToggleStock}
          />

          <div className="grid">
            {/* Institutional FII / DII Card */}
            <section className="card">
              <div className="card-head">
                <div>
                  <h2>FII &amp; DII Daily Buy / Sell Tracker</h2>
                  <span style={{ color: "var(--mute)", fontSize: 12.5 }}>
                    {institutional?.updated_at_ist
                      ? `Updated ${institutional.updated_at_ist}`
                      : "Date-wise FII/DII Cash Buy, Sell & Net Totals"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="ghost"
                    style={{ padding: "6px 12px", fontSize: 12.5 }}
                    onClick={() => setShowLogForm((v) => !v)}
                  >
                    {showLogForm ? "Close form" : "+ Log / Update Day"}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    style={{ padding: "6px 12px", fontSize: 12.5 }}
                    onClick={() => fetchInstitutional(true)}
                    disabled={loadingInst}
                  >
                    {loadingInst ? "Refreshing…" : "Refresh from NSE"}
                  </button>
                </div>
              </div>

              {showLogForm && (
                <form className="inst-form" onSubmit={handleSaveFiiDii}>
                  <div className="inst-field">
                    <label htmlFor="instDate">Date</label>
                    <input
                      id="instDate"
                      type="date"
                      className="inst-input"
                      value={logDate}
                      onChange={(e) => setLogDate(e.target.value)}
                      required
                    />
                  </div>
                  <div className="inst-field">
                    <label htmlFor="fiiBuy">FII Buy (₹ Cr)</label>
                    <input
                      id="fiiBuy"
                      type="number"
                      step="0.01"
                      className="inst-input"
                      placeholder="e.g. 14250"
                      value={fiiBuyInput}
                      onChange={(e) => setFiiBuyInput(e.target.value)}
                      required
                    />
                  </div>
                  <div className="inst-field">
                    <label htmlFor="fiiSell">FII Sell (₹ Cr)</label>
                    <input
                      id="fiiSell"
                      type="number"
                      step="0.01"
                      className="inst-input"
                      placeholder="e.g. 12960"
                      value={fiiSellInput}
                      onChange={(e) => setFiiSellInput(e.target.value)}
                      required
                    />
                  </div>
                  <div className="inst-field">
                    <label htmlFor="diiBuy">DII Buy (₹ Cr)</label>
                    <input
                      id="diiBuy"
                      type="number"
                      step="0.01"
                      className="inst-input"
                      placeholder="e.g. 11800"
                      value={diiBuyInput}
                      onChange={(e) => setDiiBuyInput(e.target.value)}
                      required
                    />
                  </div>
                  <div className="inst-field">
                    <label htmlFor="diiSell">DII Sell (₹ Cr)</label>
                    <input
                      id="diiSell"
                      type="number"
                      step="0.01"
                      className="inst-input"
                      placeholder="e.g. 9530"
                      value={diiSellInput}
                      onChange={(e) => setDiiSellInput(e.target.value)}
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    className="ghost"
                    style={{ padding: "9px 14px", borderColor: "var(--in)" }}
                    disabled={savingInst}
                  >
                    {savingInst ? "Saving…" : "Save Day"}
                  </button>
                </form>
              )}

              {latestDayInst ? (
                <>
                  <div className="stats" style={{ marginBottom: 0 }}>
                    <div className="stat" style={{ background: "var(--bg2)" }}>
                      <small>FII / FPI · {latestDayInst.date}</small>
                      <strong className={latestDayInst.fii_net >= 0 ? "up" : "dn"} style={{ fontSize: 23 }}>
                        {formatCr(latestDayInst.fii_net)}
                      </strong>
                      <small>
                        Buy {fmtPlainCr(latestDayInst.fii_buy)} · Sell {fmtPlainCr(latestDayInst.fii_sell)}
                      </small>
                    </div>

                    <div className="stat" style={{ background: "var(--bg2)" }}>
                      <small>DII · {latestDayInst.date}</small>
                      <strong className={latestDayInst.dii_net >= 0 ? "up" : "dn"} style={{ fontSize: 23 }}>
                        {formatCr(latestDayInst.dii_net)}
                      </strong>
                      <small>
                        Buy {fmtPlainCr(latestDayInst.dii_buy)} · Sell {fmtPlainCr(latestDayInst.dii_sell)}
                      </small>
                    </div>

                    <div className="stat" style={{ background: "var(--bg2)" }}>
                      <small>Day Total (FII + DII) · {latestDayInst.date}</small>
                      <strong className={latestDayInst.total_net >= 0 ? "up" : "dn"} style={{ fontSize: 23 }}>
                        {formatCr(latestDayInst.total_net)}
                      </strong>
                      <small>
                        Total Buy {fmtPlainCr(latestDayInst.total_buy)} · Total Sell {fmtPlainCr(latestDayInst.total_sell)}
                      </small>
                    </div>

                    {instTotals && (
                      <div className="stat" style={{ background: "var(--bg2)" }}>
                        <small>Cumulative ({instTotals.days} {instTotals.days === 1 ? "day" : "days"})</small>
                        <strong className={instTotals.total_net >= 0 ? "up" : "dn"} style={{ fontSize: 23 }}>
                          {formatCr(instTotals.total_net)}
                        </strong>
                        <small>
                          Buy {fmtPlainCr(instTotals.total_buy)} · Sell {fmtPlainCr(instTotals.total_sell)}
                        </small>
                      </div>
                    )}
                  </div>

                  <div className="inst-table-wrap">
                    <table className="inst-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>FII Buy</th>
                          <th>FII Sell</th>
                          <th>FII Net</th>
                          <th>DII Buy</th>
                          <th>DII Sell</th>
                          <th>DII Net</th>
                          <th>Total Buy</th>
                          <th>Total Sell</th>
                          <th>Total Net</th>
                          <th>Source</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {fiiDiiHistory.map((row) => (
                          <tr key={row.date}>
                            <td><strong>{row.date}</strong></td>
                            <td>{fmtPlainCr(row.fii_buy)}</td>
                            <td>{fmtPlainCr(row.fii_sell)}</td>
                            <td className={row.fii_net >= 0 ? "up" : "dn"}>{formatCr(row.fii_net)}</td>
                            <td>{fmtPlainCr(row.dii_buy)}</td>
                            <td>{fmtPlainCr(row.dii_sell)}</td>
                            <td className={row.dii_net >= 0 ? "up" : "dn"}>{formatCr(row.dii_net)}</td>
                            <td>{fmtPlainCr(row.total_buy)}</td>
                            <td>{fmtPlainCr(row.total_sell)}</td>
                            <td className={row.total_net >= 0 ? "up" : "dn"}>
                              <strong>{formatCr(row.total_net)}</strong>
                            </td>
                            <td style={{ color: "var(--mute)" }}>{row.source || "NSE"}</td>
                            <td>
                              <button
                                type="button"
                                className="inst-del"
                                title={`Delete ${row.date}`}
                                onClick={() => handleDeleteFiiDii(row.date)}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div>
                  <div style={{ fontSize: 12.5, color: "var(--mute)", marginBottom: 12 }}>
                    {institutional?.error
                      ? "NSE FII/DII endpoint returned 403 from this network. Click '+ Log / Update Day' above to record daily FII & DII buy/sell totals by date, or inspect highest-turnover constituents below:"
                      : "No FII/DII days logged yet. Click '+ Log / Update Day' or 'Refresh from NSE'. Highest-turnover constituents:"}
                  </div>
                  <div className="stats" style={{ marginBottom: 0 }}>
                    {topTurnoverProxy.map((st) => (
                      <button
                        key={st.symbol}
                        type="button"
                        className="stat"
                        style={{ background: "var(--bg2)", textAlign: "left" }}
                        onClick={() => handleTileClick(st.symbol)}
                      >
                        <small>{st.symbol} · {st.sector}</small>
                        <strong className={st.est_flow_cr >= 0 ? "up" : "dn"} style={{ fontSize: 22 }}>
                          {formatCr(st.est_flow_cr)}
                        </strong>
                        <small>
                          Turnover ₹{st.traded_value_cr.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr
                        </small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Sectors */}
            <section className="card">
              <div className="card-head">
                <h2>Sectors</h2>
                {focusSector && (
                  <button
                    type="button"
                    className="ghost"
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => setFocusSector(null)}
                  >
                    All sectors ✕
                  </button>
                )}
              </div>
              <div className="gauges-grid">
                {sortedSectors.map((sec) => {
                  const isPos = sec.net_flow_cr >= 0;
                  const widthPct = Math.min(100, (Math.abs(sec.net_flow_cr) / maxSecAbs) * 100);
                  return (
                    <button
                      key={sec.name}
                      type="button"
                      className="gauge"
                      aria-pressed={focusSector === sec.name}
                      onClick={() => handleToggleSector(sec.name)}
                    >
                      <div className="t">
                        <span>{sec.name}</span>
                        <b className={isPos ? "up" : "dn"}>{formatCr(sec.net_flow_cr)}</b>
                      </div>
                      <div className="track">
                        <i
                          className={isPos ? "" : "neg"}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Strongest Currents */}
            <section className="card">
              <div className="card-head">
                <h2>
                  Strongest currents{focusSector ? ` · ${focusSector}` : ""}
                </h2>
                <span style={{ color: "var(--mute)", fontSize: 12.5 }}>
                  {visibleTileStocks.length} stocks · click to inspect
                </span>
              </div>
              <div className="tiles">
                {visibleTileStocks.map((st) => {
                  const isPos = st.est_flow_cr >= 0;
                  const hue = symbolHue(st.symbol);
                  const monoLetters = st.symbol.replace(/[^A-Z]/g, "").slice(0, 2);
                  const barPct = Math.min(100, (Math.abs(st.est_flow_cr) / maxStockAbs) * 100);
                  return (
                    <button
                      key={st.symbol}
                      type="button"
                      className={`tile ${selectedSymbol === st.symbol ? "sel" : ""}`}
                      aria-label={st.symbol}
                      onClick={() => handleTileClick(st.symbol)}
                    >
                      <span className="lg">
                        <span
                          className="logo"
                          style={{
                            background: `linear-gradient(135deg, hsl(${hue} 62% 46%), hsl(${(hue + 40) % 360} 66% 30%))`,
                          }}
                        >
                          {monoLetters}
                        </span>
                        <span className="px">
                          ₹{st.price.toLocaleString("en-IN")}
                        </span>
                      </span>
                      <span>
                        <span className="n">{st.symbol}</span>
                        <small>{st.sector}</small>
                        <b className={isPos ? "up" : "dn"}>
                          {formatCr(st.est_flow_cr)}
                        </b>
                        <small className={st.change_pct >= 0 ? "up" : "dn"}>
                          {formatPct(st.change_pct)} {activeTimeframeLabel.toLowerCase()}
                        </small>
                      </span>
                      <span className="fl">
                        <i
                          style={{
                            width: `${barPct}%`,
                            background: isPos ? "var(--in)" : "var(--out)",
                          }}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        </>
      )}

      <footer>
        Live quotes via {snapshot?.source || "backend stream"} · {stocks.length} constituents in{" "}
        {selectedIndexMeta.label} ({activeTimeframeLabel.toLowerCase()}).
      </footer>

      <StockDrawer
        stock={drawerStock}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
