import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiiDiiFlowChart, SectorAnalyticsChart } from "./components/AnalyticsCharts";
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
  { key: "NIFTY 500", label: "Nifty 500" },
];

const INITIAL_TILE_LIMIT = 60;

const TIMEFRAMES = [
  { key: "today", label: "Today" },
  { key: "5d", label: "5 days" },
  { key: "1m", label: "1 month" },
  { key: "3m", label: "3 months" },
] as const;

type TimeframeKey = (typeof TIMEFRAMES)[number]["key"];
type ThemeMode = "dark" | "light";
type FlowDirectionFilter = "ALL" | "INFLOW" | "OUTFLOW";
type StockSortKey = "flow" | "change" | "turnover";

const THEME_STORAGE_KEY = "current-theme";

function getInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Ignore storage access errors
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function symbolHue(sym: string): number {
  return [...sym].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7) % 360;
}

function fmtPlainCr(val: number): string {
  return `₹${Number(val || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} Cr`;
}

function todayInIndia(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function dealField(deal: Record<string, unknown>, keys: string[]): string {
  const value = keys.map((key) => deal[key]).find((item) => item !== undefined && item !== null && item !== "");
  return value === undefined ? "—" : String(value);
}

function DealsTable({ title, deals }: { title: string; deals: Array<Record<string, unknown>> }) {
  if (!deals.length) return null;
  return (
    <div style={{ marginTop: 18 }}>
      <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>{title}</h3>
      <div className="inst-table-wrap">
        <table className="inst-table">
          <thead><tr><th>Date</th><th>Symbol</th><th>Client</th><th>Side</th><th>Quantity</th><th>Price</th></tr></thead>
          <tbody>
            {deals.map((deal, index) => (
              <tr key={`${dealField(deal, ["symbol"])}-${dealField(deal, ["clientName", "client_name"])}-${index}`}>
                <td>{dealField(deal, ["date", "tradeDate", "trade_date"])}</td>
                <td><strong>{dealField(deal, ["symbol"])}</strong></td>
                <td>{dealField(deal, ["clientName", "client_name", "client"])}</td>
                <td>{dealField(deal, ["buySell", "buy_sell", "transactionType", "side"])}</td>
                <td>{dealField(deal, ["quantity", "qty"])}</td>
                <td>{dealField(deal, ["price", "tradePrice", "trade_price"])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function App() {
  const [payload, setPayload] = useState<FlowSnapshot | null>(null);
  const [loadingTodayIndex, setLoadingTodayIndex] = useState<boolean>(false);
  const [rangeSnapshot, setRangeSnapshot] = useState<FlowSnapshot | null>(null);
  const [loadingRange, setLoadingRange] = useState<boolean>(false);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [institutional, setInstitutional] = useState<InstitutionalSummary | null>(null);
  const [loadingInst, setLoadingInst] = useState<boolean>(false);
  const [instActionError, setInstActionError] = useState<string | null>(null);
  const [showLogForm, setShowLogForm] = useState<boolean>(false);
  const [logDate, setLogDate] = useState<string>(() => todayInIndia());
  const [writeToken, setWriteToken] = useState<string>("");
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

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [stockQuery, setStockQuery] = useState<string>("");
  const [directionFilter, setDirectionFilter] = useState<FlowDirectionFilter>("ALL");
  const [stockSort, setStockSort] = useState<StockSortKey>("flow");
  const [showAllStocks, setShowAllStocks] = useState<boolean>(false);

  const prevTodaySelectionRef = useRef<{ index: IndexKey; timeframe: TimeframeKey }>({
    index: "NIFTY 50",
    timeframe: "today",
  });
  const emptyTodayAttemptedRef = useRef<Set<string>>(new Set());

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  const fetchInstitutional = useCallback((forceRefresh = false) => {
    setLoadingInst(true);
    const url = `${API_BASE}/api/institutional/summary${forceRefresh ? "?refresh=true" : ""}`;
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Institutional data request failed (${r.status}).`);
        return r.json();
      })
      .then((data: InstitutionalSummary) => {
        setInstitutional(data);
        setInstActionError(null);
      })
      .catch((err: unknown) => {
        setInstActionError(err instanceof Error ? err.message : "Could not load institutional data.");
      })
      .finally(() => setLoadingInst(false));
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => fetchInstitutional(false), 900_000);
    return () => window.clearInterval(timer);
  }, [fetchInstitutional]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryMs = 2000;
    let retryTimer: number | undefined;
    let alive = true;

    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onmessage = (evt) => {
        retryMs = 2000;
        try {
          const data = JSON.parse(evt.data) as FlowSnapshot;
          if (data?.stocks?.length || data?.indices) {
            setPayload((prev) => {
              if (!prev?.indices || !data?.indices) return data;
              const mergedIndices: Record<string, FlowSnapshot> = { ...data.indices };
              for (const [key, prevSnap] of Object.entries(prev.indices) as Array<
                [string, FlowSnapshot]
              >) {
                const nextSnap = mergedIndices[key];
                if (
                  prevSnap?.stocks?.length &&
                  (!nextSnap || (!nextSnap.stocks?.length && !nextSnap.error))
                ) {
                  mergedIndices[key] = nextSnap?.index
                    ? { ...prevSnap, index: nextSnap.index }
                    : prevSnap;
                }
              }
              return { ...data, indices: mergedIndices };
            });
          }
        } catch {
          // Ignore non-JSON or malformed WebSocket frames
        }
      };
      ws.onclose = () => {
        if (!alive) return;
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 1.5, 10000);
      };
    };

    connect();
    fetch(`${API_BASE}/api/snapshot`)
      .then((r) => {
        if (!r.ok) throw new Error(`Snapshot failed (${r.status}).`);
        return r.json() as Promise<FlowSnapshot>;
      })
      .then((data) => {
        if (!alive) return;
        if (data?.stocks?.length || data?.indices) {
          setPayload((prev) => (prev && (prev.stocks?.length || prev.indices) ? prev : data));
        }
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
      setRangeError(null);
      setLoadingRange(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoadingRange(true);
    setRangeSnapshot(null);
    setRangeError(null);
    fetch(
      `${API_BASE}/api/snapshot?index=${encodeURIComponent(selectedIndex)}&range=${encodeURIComponent(timeframe)}`,
      { signal: controller.signal }
    )
      .then((r) => {
        if (!r.ok) throw new Error(`Unable to load ${timeframe} flow (${r.status}).`);
        return r.json() as Promise<FlowSnapshot>;
      })
      .then((data) => {
        if (!cancelled) setRangeSnapshot(data);
      })
      .catch((err: unknown) => {
        if (!cancelled && !controller.signal.aborted) {
          setRangeError(err instanceof Error ? err.message : `Unable to load ${timeframe} flow.`);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRange(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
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

  const hasTodayStocks = (todaySnapshot?.stocks?.length ?? 0) > 0;
  const hasPayload = payload !== null;

  useEffect(() => {
    if (hasTodayStocks) {
      emptyTodayAttemptedRef.current.delete(selectedIndex);
    }
  }, [selectedIndex, hasTodayStocks]);

  // Trigger on-demand snapshot fetch when switching index or when selected index has 0 constituents in "today" view
  useEffect(() => {
    const prev = prevTodaySelectionRef.current;
    const selectionChanged =
      prev.index !== selectedIndex || prev.timeframe !== timeframe;
    prevTodaySelectionRef.current = { index: selectedIndex, timeframe };

    if (timeframe !== "today") {
      setLoadingTodayIndex(false);
      return;
    }

    const needsEmptyFetch =
      hasPayload &&
      !hasTodayStocks &&
      !emptyTodayAttemptedRef.current.has(selectedIndex);

    if (!selectionChanged && !needsEmptyFetch) {
      return;
    }

    if (selectionChanged) {
      emptyTodayAttemptedRef.current.delete(selectedIndex);
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoadingTodayIndex(true);

    fetch(`${API_BASE}/api/snapshot?index=${encodeURIComponent(selectedIndex)}`, {
      signal: controller.signal,
    })
      .then((r) => {
        if (!r.ok) {
          throw new Error(`Unable to load ${selectedIndex} snapshot (${r.status}).`);
        }
        return r.json() as Promise<FlowSnapshot>;
      })
      .then((data) => {
        if (cancelled) return;
        const incoming: FlowSnapshot = data?.indices?.[selectedIndex] ?? data;
        if (!incoming?.stocks?.length) {
          emptyTodayAttemptedRef.current.add(selectedIndex);
        } else {
          emptyTodayAttemptedRef.current.delete(selectedIndex);
        }
        setPayload((current) => {
          if (!current) {
            return {
              ...incoming,
              available_indices: data?.available_indices?.length
                ? data.available_indices
                : DEFAULT_INDICES,
              indices: {
                ...(data?.indices ?? {}),
                [selectedIndex]: incoming,
              },
            };
          }
          return {
            ...current,
            ...(selectedIndex === "NIFTY 50" ? incoming : {}),
            available_indices: data?.available_indices?.length
              ? data.available_indices
              : current.available_indices,
            indices: {
              ...(current.indices ?? {}),
              ...(data?.indices ?? {}),
              [selectedIndex]: incoming,
            },
          };
        });
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          emptyTodayAttemptedRef.current.add(selectedIndex);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTodayIndex(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedIndex, timeframe, hasTodayStocks, hasPayload]);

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

  const sectorScopedStocks = useMemo(
    () => (focusSector ? stocks.filter((s) => s.sector === focusSector) : stocks),
    [stocks, focusSector]
  );

  const visibleTileStocks = useMemo(() => {
    const query = stockQuery.trim().toLowerCase();
    const filtered = sectorScopedStocks.filter((st) => {
      if (directionFilter === "INFLOW" && st.est_flow_cr < 0) return false;
      if (directionFilter === "OUTFLOW" && st.est_flow_cr >= 0) return false;
      if (query) {
        const matchesSymbol = st.symbol.toLowerCase().includes(query);
        const matchesName = (st.name || "").toLowerCase().includes(query);
        if (!matchesSymbol && !matchesName) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (stockSort === "change") return b.change_pct - a.change_pct;
      if (stockSort === "turnover") return b.traded_value_cr - a.traded_value_cr;
      return b.est_flow_cr - a.est_flow_cr;
    });
  }, [sectorScopedStocks, stockQuery, directionFilter, stockSort]);

  useEffect(() => {
    setShowAllStocks(false);
  }, [selectedIndex, focusSector, stockQuery, directionFilter]);

  const hasSearchOrSectorFilter =
    Boolean(focusSector) || stockQuery.trim().length > 0;
  const canLimitTiles =
    visibleTileStocks.length > INITIAL_TILE_LIMIT && !hasSearchOrSectorFilter;
  const displayedTileStocks =
    canLimitTiles && !showAllStocks
      ? visibleTileStocks.slice(0, INITIAL_TILE_LIMIT)
      : visibleTileStocks;

  const handleResetStockFilters = useCallback(() => {
    setStockQuery("");
    setDirectionFilter("ALL");
    setStockSort("flow");
    setShowAllStocks(false);
    if (focusSector && !stocks.some((s) => s.sector === focusSector)) {
      setFocusSector(null);
    }
  }, [focusSector, stocks]);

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
    setSelectedSymbol(symbol);
    setDrawerOpen(true);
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
    setInstActionError(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (writeToken.trim()) headers.Authorization = `Bearer ${writeToken.trim()}`;
      const resp = await fetch(`${API_BASE}/api/institutional/fii-dii`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          date: logDate,
          fii_buy: Number(fiiBuyInput) || 0,
          fii_sell: Number(fiiSellInput) || 0,
          dii_buy: Number(diiBuyInput) || 0,
          dii_sell: Number(diiSellInput) || 0,
        }),
      });
      const result = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(result?.detail || `Save failed (${resp.status}).`);
      setInstitutional(result as InstitutionalSummary);
      setShowLogForm(false);
      setFiiBuyInput("");
      setFiiSellInput("");
      setDiiBuyInput("");
      setDiiSellInput("");
    } catch (err) {
      setInstActionError(err instanceof Error ? err.message : "Could not save FII/DII data.");
    } finally {
      setSavingInst(false);
    }
  };

  const handleDeleteFiiDii = async (dateStr: string) => {
    setInstActionError(null);
    try {
      const headers: Record<string, string> = {};
      if (writeToken.trim()) headers.Authorization = `Bearer ${writeToken.trim()}`;
      const resp = await fetch(
        `${API_BASE}/api/institutional/fii-dii/${encodeURIComponent(dateStr)}`,
        { method: "DELETE", headers }
      );
      const result = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(result?.detail || `Delete failed (${resp.status}).`);
      setInstitutional(result as InstitutionalSummary);
    } catch (err) {
      setInstActionError(err instanceof Error ? err.message : "Could not delete FII/DII data.");
    }
  };

  const updatedLabel = useMemo(() => {
    if (!snapshot?.updated_at_ist) return "connecting…";
    const d = new Date(snapshot.updated_at_ist);
    if (Number.isNaN(d.getTime())) return snapshot.updated_at_ist;
    return (
      d.toLocaleString("en-GB", {
        timeZone: "Asia/Kolkata",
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
        <div className="rgt">
          <div className="status">
            <b className={isMarketLive ? "is-live" : ""}>
              {isMarketLive ? "Market live" : "Market closed"}
            </b>{" "}
            – last updated {updatedLabel}
          </div>
          <button
            type="button"
            className="theme-toggle"
            onClick={handleToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            aria-pressed={theme === "light"}
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? (
              <>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
                <span>Light</span>
              </>
            ) : (
              <>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
                <span>Dark</span>
              </>
            )}
          </button>
        </div>
      </header>

      <h1>
        Positive pressure is highest in {topSectorLabel}{" "}
        <span>{activeTimeframeLabel.toLowerCase()}</span>
      </h1>
      <p className="sub">
        Estimated pressure is calculated from traded value and each close price’s position in its high–low range, then grouped by sector and stock.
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
          {!loadingRange && loadingTodayIndex && stocks.length === 0 && (
            <span style={{ fontSize: 12.5, color: "var(--mute)" }}>
              Loading {selectedIndexMeta.label} constituents…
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
          <small>{selectedIndexMeta.label} · {snapshot?.source || "waiting for source"}</small>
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
          {snapshot?.index?.change_pct_source && (
            <small>{snapshot.index.change_pct_source}</small>
          )}
        </div>

        <div className="stat">
          <small>Estimated net pressure ({activeTimeframeLabel.toLowerCase()})</small>
          <strong className={netFlow >= 0 ? "up" : "dn"}>
            {formatCr(netFlow)}
          </strong>
          <small>
            {buyCount} positive, {sellCount} negative pressure proxies
          </small>
        </div>

        <div className="stat">
          <small>Positive-pressure share</small>
          <strong>{buyShare}%</strong>
          <div className="split">
            <i style={{ width: `${buyShare}%` }} />
          </div>
        </div>
      </div>

      {rangeError && (
        <div role="status" className="empty-state" style={{ marginBottom: 14 }}>
          {rangeError} Showing today&apos;s snapshot instead.
        </div>
      )}

      {snapshot?.error && (
        <div role="status" className="empty-state" style={{ marginBottom: 14 }}>
          Quote refresh issue: {snapshot.error} The displayed values may be from the last successful update ({updatedLabel}).
        </div>
      )}

      {!snapshot || stocks.length === 0 ? (
        <div className="card empty-state" role="status">
          {loadingTodayIndex
            ? `Loading ${selectedIndexMeta.label} constituents…`
            : snapshot?.error || `Connecting to live ${selectedIndexMeta.label} stream (${WS_URL})...`}
        </div>
      ) : (
        <>
          <FlowField
            indexLabel={selectedIndexMeta.label}
            indexNetFlowCr={netFlow}
            sectors={sortedSectors}
            stocks={stocks}
            focusSector={focusSector}
            selectedSymbol={selectedSymbol}
            isPaused={isPaused}
            replayNonce={replayNonce}
            onToggleSector={handleToggleSector}
            onToggleStock={handleToggleStock}
          />

          <div className="analytics-grid">
            <SectorAnalyticsChart
              sectors={sortedSectors}
              stocks={stocks}
              focusSector={focusSector}
              onToggleSector={handleToggleSector}
            />
            <FiiDiiFlowChart history={fiiDiiHistory} />
          </div>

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
                      min="0"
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
                      min="0"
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
                      min="0"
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
                      min="0"
                    />
                  </div>
                  <div className="inst-field">
                    <label htmlFor="writeToken">Admin token (if configured)</label>
                    <input
                      id="writeToken"
                      type="password"
                      className="inst-input"
                      autoComplete="off"
                      value={writeToken}
                      onChange={(e) => setWriteToken(e.target.value)}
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
              {instActionError && (
                <div role="alert" style={{ color: "var(--out)", fontSize: 12.5, marginTop: 10 }}>
                  {instActionError}
                </div>
              )}
              {institutional?.error && (
                <div className="inst-notice" role="status">
                  <span className="inst-notice-text">
                    {institutional.error.includes("403") &&
                    (/https?:\/\//i.test(institutional.error) ||
                      /Client error|HTTPStatusError/i.test(institutional.error) ||
                      institutional.error.length < 30)
                      ? "NSE live feed blocked automated requests from this server IP (HTTP 403). Showing cached history — log or update daily FII/DII totals manually."
                      : institutional.error}
                  </span>
                  {!showLogForm && (
                    <button
                      type="button"
                      className="inst-notice-btn"
                      onClick={() => setShowLogForm(true)}
                    >
                      Log / Update Day
                    </button>
                  )}
                </div>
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
              <DealsTable title="Nifty 50 bulk deals" deals={institutional?.bulk_deals ?? []} />
              <DealsTable title="Nifty 50 block deals" deals={institutional?.block_deals ?? []} />
            </section>

            {/* Sectors */}
            <section className="card">
              <div className="card-head">
                <h2>Estimated pressure by sector</h2>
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
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ color: "var(--mute)", fontSize: 12.5 }}>
                    {canLimitTiles && !showAllStocks
                      ? `Showing ${displayedTileStocks.length} of ${visibleTileStocks.length} stocks · click to inspect`
                      : visibleTileStocks.length === sectorScopedStocks.length
                        ? `${visibleTileStocks.length} stocks · click to inspect`
                        : `${visibleTileStocks.length} of ${sectorScopedStocks.length} stocks · click to inspect`}
                  </span>
                  {canLimitTiles && (
                    <button
                      type="button"
                      className="ghost"
                      style={{ padding: "5px 12px", fontSize: 12.5 }}
                      onClick={() => setShowAllStocks((prev) => !prev)}
                    >
                      {showAllStocks
                        ? "Show top 60"
                        : `Show all ${visibleTileStocks.length} stocks`}
                    </button>
                  )}
                </div>
              </div>
              <div className="stocks-toolbar">
                <input
                  type="search"
                  className="search-input"
                  placeholder="Filter symbol or company…"
                  aria-label="Filter symbol or company"
                  value={stockQuery}
                  onChange={(e) => setStockQuery(e.target.value)}
                />
                <div className="seg" role="group" aria-label="Filter by flow direction">
                  {(
                    [
                      { key: "ALL", label: "All" },
                      { key: "INFLOW", label: "Inflow" },
                      { key: "OUTFLOW", label: "Outflow" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={directionFilter === opt.key}
                      onClick={() => setDirectionFilter(opt.key)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <select
                  className="ghost"
                  value={stockSort}
                  onChange={(e) => setStockSort(e.target.value as StockSortKey)}
                  aria-label="Sort stocks"
                >
                  <option value="flow">Flow (₹ Cr)</option>
                  <option value="change">Change %</option>
                  <option value="turnover">Turnover</option>
                </select>
              </div>
              {visibleTileStocks.length === 0 ? (
                <div className="empty-state" style={{ textAlign: "center", padding: "28px 16px" }}>
                  <div style={{ marginBottom: 12 }}>
                    No stocks match the current filters
                    {focusSector ? ` in ${focusSector}` : ""}.
                  </div>
                  <button
                    type="button"
                    className="ghost"
                    onClick={handleResetStockFilters}
                  >
                    Reset filters
                  </button>
                </div>
              ) : (
                <div className="tiles">
                  {displayedTileStocks.map((st) => {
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
              )}
            </section>
          </div>
        </>
      )}

      <footer>
        Quotes via {snapshot?.source || "backend stream"} · {stocks.length} constituents in{" "}
        {selectedIndexMeta.label} ({activeTimeframeLabel.toLowerCase()}).{" "}
        <a
          href="https://github.com/raghukapil/nifty50-follow-the-money/blob/main/METHODOLOGY.md"
          target="_blank"
          rel="noopener noreferrer"
        >
          Methodology
        </a>{" "}
        · Not investment advice — flow figures are estimates, not exchange-reported net buying or selling.
      </footer>

      <StockDrawer
        stock={drawerStock}
        quoteSource={snapshot?.source}
        quoteUpdatedAt={snapshot?.updated_at_ist}
        timeframeLabel={activeTimeframeLabel.toLowerCase()}
        onSelectSymbol={(sym) => {
          setSelectedSymbol(sym);
          setDrawerOpen(true);
        }}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
