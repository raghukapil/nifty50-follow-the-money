import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiiDiiFlowChart, SectorAnalyticsChart } from "./components/AnalyticsCharts";
import FlowField from "./components/FlowField";
import KeyPoints from "./components/KeyPoints";
import StockDrawer from "./components/StockDrawer";
import SwingSuggestions from "./components/SwingSuggestions";
import { FlowSnapshot, IndexKey, IndexMeta, InstitutionalSummary, StockFlow, SwingSuggestionsResponse } from "./types";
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
type NavTargetId =
  | "flow-overview"
  | "sector-rotation"
  | "fii-dii-desk"
  | "stock-screener"
  | "deals-section";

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

function DealsTable({
  title,
  deals,
  emptyText,
}: {
  title: string;
  deals: Array<Record<string, unknown>>;
  emptyText?: string;
}) {
  return (
    <div className="deals-card glass-sub card-pad">
      <h3>{title}</h3>
      {!deals.length ? (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--mute)" }}>
          {emptyText || "No recent deals reported."}
        </p>
      ) : (
        <div className="inst-table-wrap">
          <table className="inst-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Symbol</th>
                <th>Client</th>
                <th>Side</th>
                <th>Quantity</th>
                <th>Price</th>
              </tr>
            </thead>
            <tbody>
              {deals.map((deal, index) => {
                const side = dealField(deal, ["buySell", "buy_sell", "transactionType", "side"]);
                const isBuy = /^b/i.test(side);
                const isSell = /^s/i.test(side);
                return (
                  <tr
                    key={`${dealField(deal, ["symbol"])}-${dealField(deal, ["clientName", "client_name"])}-${index}`}
                  >
                    <td>{dealField(deal, ["date", "tradeDate", "trade_date"])}</td>
                    <td>
                      <strong>{dealField(deal, ["symbol"])}</strong>
                    </td>
                    <td>{dealField(deal, ["clientName", "client_name", "client"])}</td>
                    <td className={isBuy ? "delta-pos" : isSell ? "delta-neg" : undefined}>{side}</td>
                    <td>{dealField(deal, ["quantity", "qty"])}</td>
                    <td>{dealField(deal, ["price", "tradePrice", "trade_price"])}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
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
  const [instExpanded, setInstExpanded] = useState<boolean>(false);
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
  const [railCollapsed, setRailCollapsed] = useState<boolean>(false);
  const [activeNav, setActiveNav] = useState<NavTargetId>("flow-overview");
  const [stockQuery, setStockQuery] = useState<string>("");
  const [directionFilter, setDirectionFilter] = useState<FlowDirectionFilter>("ALL");
  const [stockSort, setStockSort] = useState<StockSortKey>("flow");
  const [showAllStocks, setShowAllStocks] = useState<boolean>(false);

  const [suggestions, setSuggestions] = useState<SwingSuggestionsResponse | null>(null);
  const [suggestionsStatus, setSuggestionsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);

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

  const fetchSuggestions = useCallback((index: IndexKey) => {
    setSuggestionsStatus("loading");
    setSuggestionsError(null);
    fetch(`${API_BASE}/api/swing/suggestions?index=${encodeURIComponent(index)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Swing suggestions request failed (${r.status}).`);
        return r.json();
      })
      .then((data: SwingSuggestionsResponse) => {
        setSuggestions(data);
        setSuggestionsStatus("ready");
      })
      .catch((err: unknown) => {
        setSuggestionsError(err instanceof Error ? err.message : "Could not load swing suggestions.");
        setSuggestionsStatus("error");
      });
  }, []);

  useEffect(() => {
    fetchSuggestions(selectedIndex);
  }, [selectedIndex, fetchSuggestions]);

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
  const bottomSectorLabel =
    sortedSectors[sortedSectors.length - 1]?.name || selectedIndex;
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

  const { totalInflowCr, totalOutflowCr } = useMemo(() => {
    let inflow = 0;
    let outflow = 0;
    for (const s of stocks) {
      if (s.est_flow_cr >= 0) inflow += s.est_flow_cr;
      else outflow += Math.abs(s.est_flow_cr);
    }
    return { totalInflowCr: inflow, totalOutflowCr: outflow };
  }, [stocks]);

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
  const instDisplayNet = instTotals?.total_net ?? latestDayInst?.total_net ?? null;
  const instNetIsBuy = instDisplayNet !== null && instDisplayNet >= 0;
  const instNetDirectionLabel = instNetIsBuy ? "BUY" : "SELL";
  const railFiiNet = instTotals?.fii_net ?? latestDayInst?.fii_net ?? null;
  const railDiiNet = instTotals?.dii_net ?? latestDayInst?.dii_net ?? null;
  const railPulseDays = instTotals?.days ?? fiiDiiHistory.length;

  const handleNavJump = useCallback(
    (target: NavTargetId, expandInst = false) => {
      setActiveNav(target);
      if (expandInst && !instExpanded) {
        setInstExpanded(true);
        window.setTimeout(() => {
          document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 60);
        return;
      }
      document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [instExpanded]
  );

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
    <>
      <div className="ambient-backdrop" aria-hidden="true">
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <div className="orb orb-3" />
        <div className="orb orb-4" />
      </div>

      <div className={`app-shell${railCollapsed ? " rail-collapsed" : ""}`}>
        {/* Collapsible Frosted-Glass Left Navigation Rail */}
        <aside className="left-rail glass-panel" aria-label="Primary Navigation">
          <div>
            <div className="rail-brand">
              <a
                className="brand-link"
                href="#flow-overview"
                onClick={(e) => {
                  e.preventDefault();
                  handleNavJump("flow-overview");
                }}
              >
                <span className="brand-ring" aria-hidden="true">
                  <span className="brand-ring-core" />
                </span>
                <span className="brand-text-wrap">
                  <span className="brand-name">current</span>
                  <span className="brand-sub">Money Flow Desk</span>
                </span>
              </a>
              <button
                type="button"
                className="rail-collapse-btn"
                onClick={() => setRailCollapsed((prev) => !prev)}
                title={railCollapsed ? "Expand navigation rail" : "Collapse navigation rail"}
                aria-label={railCollapsed ? "Expand navigation rail" : "Collapse navigation rail"}
                aria-expanded={!railCollapsed}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                  style={{
                    transform: railCollapsed ? "rotate(180deg)" : undefined,
                    transition: "transform 200ms ease",
                  }}
                >
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
            </div>

            <nav className="rail-nav">
              <button
                type="button"
                className={`rail-item${activeNav === "flow-overview" ? " active" : ""}`}
                onClick={() => handleNavJump("flow-overview")}
                title="Flow Overview"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3 12h4l3-7 4 14 3-7h4" />
                </svg>
                <span className="nav-label">Flow Overview</span>
              </button>

              <button
                type="button"
                className={`rail-item${activeNav === "sector-rotation" ? " active" : ""}`}
                onClick={() => handleNavJump("sector-rotation")}
                title="Sector Rotation"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 3v9l6.5 3.5" />
                </svg>
                <span className="nav-label">Sector Rotation</span>
              </button>

              <button
                type="button"
                className={`rail-item${activeNav === "fii-dii-desk" ? " active" : ""}`}
                onClick={() => handleNavJump("fii-dii-desk", true)}
                title="FII / DII Desk"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3 20h18M6 16v-5M12 16V7M18 16v-8" />
                </svg>
                <span className="nav-label">FII / DII Desk</span>
              </button>

              <button
                type="button"
                className={`rail-item${activeNav === "stock-screener" ? " active" : ""}`}
                onClick={() => handleNavJump("stock-screener")}
                title="Stock Screener"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <rect x="3" y="4" width="7" height="7" rx="2" />
                  <rect x="14" y="4" width="7" height="7" rx="2" />
                  <rect x="3" y="14" width="7" height="7" rx="2" />
                  <rect x="14" y="14" width="7" height="7" rx="2" />
                </svg>
                <span className="nav-label">Stock Screener</span>
              </button>

              <button
                type="button"
                className={`rail-item${activeNav === "deals-section" ? " active" : ""}`}
                onClick={() => handleNavJump("deals-section", true)}
                title="Deals"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                </svg>
                <span className="nav-label">Deals</span>
              </button>
            </nav>
          </div>

          <div className="rail-footer-card">
            <div className="rail-footer-label">
              {railPulseDays > 0 ? `${railPulseDays}D Institutional Pulse` : "10D Institutional Pulse"}
            </div>
            <div className="rail-footer-stat">
              <span style={{ color: "var(--fii)" }}>FII Net</span>
              <span
                className={
                  railFiiNet === null ? undefined : railFiiNet >= 0 ? "delta-pos" : "delta-neg"
                }
              >
                {railFiiNet !== null ? formatCr(railFiiNet) : "—"}
              </span>
            </div>
            <div className="rail-footer-stat">
              <span style={{ color: "var(--hi)" }}>DII Net</span>
              <span
                className={
                  railDiiNet === null ? undefined : railDiiNet >= 0 ? "delta-pos" : "delta-neg"
                }
              >
                {railDiiNet !== null ? formatCr(railDiiNet) : "—"}
              </span>
            </div>
          </div>
        </aside>

        {/* Main Fluid Workspace */}
        <main className="main-area">
          {/* Sticky Glass Top Command Bar */}
          <header className="topbar glass-strong">
            <div className="topbar-left">
              <a
                className="topbar-mark"
                href="#flow-overview"
                onClick={(e) => {
                  e.preventDefault();
                  handleNavJump("flow-overview");
                }}
              >
                <span
                  className="brand-ring"
                  style={{ width: 24, height: 24, flexBasis: 24 }}
                  aria-hidden="true"
                >
                  <span className="brand-ring-core" style={{ inset: 6 }} />
                </span>
                <span>current</span>
              </a>

              <div className={`live-pill${isMarketLive ? "" : " is-closed"}`}>
                <span className="live-dot" aria-hidden="true" />
                <span>{isMarketLive ? "Market live" : "Market closed"}</span>
                <span className="ist-time">{updatedLabel}</span>
              </div>
            </div>

            <div className="topbar-controls">
              <select
                className="glass-select"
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
                    className={timeframe === tf.key ? "active" : undefined}
                    aria-pressed={timeframe === tf.key}
                    onClick={() => setTimeframe(tf.key)}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>

              {loadingRange && (
                <span style={{ fontSize: 12, color: "var(--mute)" }}>
                  Loading {activeTimeframeLabel.toLowerCase()}…
                </span>
              )}
              {!loadingRange && loadingTodayIndex && stocks.length === 0 && (
                <span style={{ fontSize: 12, color: "var(--mute)" }}>
                  Loading {selectedIndexMeta.label}…
                </span>
              )}

              <button
                type="button"
                className="glass-btn"
                onClick={() => setIsPaused((p) => !p)}
              >
                <span aria-hidden="true">{isPaused ? "▶" : "⏸"}</span>
                <span>{isPaused ? "Resume flow" : "Pause flow"}</span>
              </button>

              <button
                type="button"
                className="glass-btn"
                onClick={() => setReplayNonce((n) => n + 1)}
              >
                <span aria-hidden="true">↻</span>
                <span>Replay the session</span>
              </button>

              <button
                type="button"
                className="glass-btn theme-toggle"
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

          {/* Hero Title Block */}
          <section className="hero-block" id="flow-overview">
            <div>
              <div className="hero-eyebrow">NSE Institutional &amp; Constituent Money-Flow Terminal</div>
              <h1 className="hero-title">
                {netFlow >= 0 ? (
                  <>
                    Positive pressure is highest in {topSectorLabel}{" "}
                    <span>{activeTimeframeLabel.toLowerCase()}</span>
                  </>
                ) : (
                  <>
                    Money is flowing out — heaviest in {bottomSectorLabel}{" "}
                    <span>{activeTimeframeLabel.toLowerCase()}</span>
                  </>
                )}
              </h1>
              <p className="hero-sub">
                Estimated pressure is calculated from traded value and each close price’s position in its high–low range, then grouped by sector and stock.
              </p>
            </div>
            <div className="hero-badges">
              {railFiiNet !== null && (
                <span className="chip fii">FII {formatCr(railFiiNet)}</span>
              )}
              {railDiiNet !== null && (
                <span className="chip hi">DII {formatCr(railDiiNet)}</span>
              )}
              {focusSector && (
                <button
                  type="button"
                  className="chip in"
                  style={{ cursor: "pointer" }}
                  onClick={() => setFocusSector(null)}
                  title="Clear sector filter"
                >
                  Sector Focus: {focusSector} ✕
                </button>
              )}
            </div>
          </section>

          <KeyPoints
            netFlow={netFlow}
            buyCount={buyCount}
            sellCount={sellCount}
            regime={suggestions?.regime ?? null}
            topSuggestion={suggestions?.suggestions?.[0] ?? null}
            fiiNet={railFiiNet}
            diiNet={railDiiNet}
            instDays={railPulseDays}
          />

          {/* 12-Col Bento Grid */}
          <div className="bento-grid">
            {/* 3-Card Glass KPI Row (4 + 4 + 4) */}
            <article className="kpi-card glass-panel col-4">
              <div className="kpi-top">
                <span className="kpi-label">{selectedIndexMeta.label}</span>
                <span className="chip">{snapshot?.source || "waiting for source"}</span>
              </div>
              <div className="kpi-value">
                {snapshot?.index
                  ? snapshot.index.price.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })
                  : "—"}
              </div>
              <div className="kpi-foot">
                <span
                  className={
                    snapshot?.index
                      ? snapshot.index.change >= 0
                        ? "delta-pos"
                        : "delta-neg"
                      : undefined
                  }
                >
                  {snapshot?.index
                    ? `${snapshot.index.change >= 0 ? "+" : ""}${snapshot.index.change.toFixed(
                        2
                      )} (${formatPct(snapshot.index.change_pct)}) ${activeTimeframeLabel.toLowerCase()}`
                    : "Waiting for index quote"}
                </span>
                {snapshot?.index?.change_pct_source && (
                  <span>{snapshot.index.change_pct_source}</span>
                )}
              </div>
            </article>

            <article className="kpi-card glass-panel col-4">
              <div className="kpi-top">
                <span className="kpi-label">
                  Estimated net pressure ({activeTimeframeLabel.toLowerCase()})
                </span>
                <span className={`chip ${netFlow >= 0 ? "in" : "out"}`}>
                  {netFlow >= 0 ? "Net Inflow" : "Net Outflow"}
                </span>
              </div>
              <div className={`kpi-value ${netFlow >= 0 ? "delta-pos" : "delta-neg"}`}>
                {formatCr(netFlow)}
              </div>
              <div className="kpi-foot">
                <span>
                  {buyCount} positive · {sellCount} negative pressure proxies
                </span>
                <span>Turnover proxy</span>
              </div>
            </article>

            <article className="kpi-card glass-panel col-4">
              <div className="kpi-top">
                <span className="kpi-label">Positive-pressure share</span>
                <span className="chip">{buyShare}%</span>
              </div>
              <div className="kpi-value">{buyShare}%</div>
              <div>
                <div className="split-bar">
                  <div className="split-fill" style={{ width: `${buyShare}%` }} />
                </div>
                <div className="kpi-foot" style={{ marginTop: 6 }}>
                  <span className="delta-pos">
                    Inflow ₹{Math.round(totalInflowCr).toLocaleString("en-IN")} Cr
                  </span>
                  <span className="delta-neg">
                    Outflow ₹{Math.round(totalOutflowCr).toLocaleString("en-IN")} Cr
                  </span>
                </div>
              </div>
            </article>

            {rangeError && (
              <div role="status" className="glass-panel empty-state col-12">
                {rangeError} Showing today&apos;s snapshot instead.
              </div>
            )}

            {snapshot?.error && (
              <div role="status" className="glass-panel empty-state col-12">
                Quote refresh issue: {snapshot.error} The displayed values may be from the last successful update ({updatedLabel}).
              </div>
            )}

            {!snapshot || stocks.length === 0 ? (
              <div className="glass-panel empty-state col-12" role="status">
                {loadingTodayIndex
                  ? `Loading ${selectedIndexMeta.label} constituents…`
                  : snapshot?.error || `Connecting to live ${selectedIndexMeta.label} stream (${WS_URL})...`}
              </div>
            ) : (
              <>
                {/* 8 + 4 Desktop Split: FlowField Canvas + Estimated Pressure by Sector */}
                <section className="glass-panel card-pad col-8">
                  <div className="card-head">
                    <div className="card-title-group">
                      <h2>Money Flow Field</h2>
                      <p>Live Bezier capital streams: Index → Sectors → Leading Stocks</p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {focusSector && (
                        <button
                          type="button"
                          className="glass-btn"
                          style={{ padding: "5px 10px", fontSize: 12 }}
                          onClick={() => setFocusSector(null)}
                        >
                          All sectors ✕
                        </button>
                      )}
                      <span className="chip">{isPaused ? "Paused" : "Streaming 60 fps"}</span>
                    </div>
                  </div>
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
                </section>

                <aside className="glass-panel card-pad col-4" id="sector-rotation">
                  <div className="card-head">
                    <div className="card-title-group">
                      <h2>Estimated pressure by sector</h2>
                      <p>Click a sector to filter streams &amp; tiles</p>
                    </div>
                    {focusSector && (
                      <button
                        type="button"
                        className="glass-btn"
                        style={{ padding: "5px 10px", fontSize: 11.5 }}
                        onClick={() => setFocusSector(null)}
                      >
                        All sectors ✕
                      </button>
                    )}
                  </div>
                  <div className="sector-list">
                    {sortedSectors.map((sec) => {
                      const isPos = sec.net_flow_cr >= 0;
                      const widthPct = Math.min(100, (Math.abs(sec.net_flow_cr) / maxSecAbs) * 100);
                      const isActive = focusSector === sec.name;
                      return (
                        <button
                          key={sec.name}
                          type="button"
                          className={`gauge-btn glass-sub${isActive ? " active" : ""}`}
                          aria-pressed={isActive}
                          onClick={() => handleToggleSector(sec.name)}
                        >
                          <div className="gauge-row">
                            <span>{sec.name}</span>
                            <span className="gauge-metrics">
                              <span className={isPos ? "delta-pos" : "delta-neg"}>
                                {formatCr(sec.net_flow_cr)}
                              </span>
                              <span style={{ color: "var(--mute)" }}>
                                {formatPct(sec.avg_change_pct)}
                              </span>
                            </span>
                          </div>
                          <div className="track">
                            <div
                              className={`track-fill ${isPos ? "in" : "out"}`}
                              style={{ width: `${widthPct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                {/* 6 + 6 Analytics Row */}
                <SectorAnalyticsChart
                  sectors={sortedSectors}
                  stocks={stocks}
                  focusSector={focusSector}
                  onToggleSector={handleToggleSector}
                />
                <FiiDiiFlowChart history={fiiDiiHistory} />

                {/* Swing Suggestions */}
                <SwingSuggestions
                  data={suggestions}
                  status={suggestionsStatus}
                  error={suggestionsError}
                  onOpenStock={handleTileClick}
                  onRefresh={() => fetchSuggestions(selectedIndex)}
                />

                {/* Strongest Currents Stock Screener */}
                <section className="glass-panel card-pad col-12" id="stock-screener">
                  <div className="card-head">
                    <div className="card-title-group">
                      <h2>
                        Strongest currents{focusSector ? ` · ${focusSector}` : ""}
                      </h2>
                      <p>
                        {canLimitTiles && !showAllStocks
                          ? `Showing ${displayedTileStocks.length} of ${visibleTileStocks.length} stocks · click to inspect`
                          : visibleTileStocks.length === sectorScopedStocks.length
                            ? `${visibleTileStocks.length} stocks · click to inspect`
                            : `${visibleTileStocks.length} of ${sectorScopedStocks.length} stocks · click to inspect`}
                      </p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <span className="chip">
                        {displayedTileStocks.length} of {visibleTileStocks.length} stocks
                      </span>
                      {canLimitTiles && (
                        <button
                          type="button"
                          className="glass-btn"
                          style={{ padding: "6px 12px", fontSize: 12.5 }}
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
                    <div className="toolbar-left">
                      <div className="search-box">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                          <circle cx="11" cy="11" r="7" />
                          <path d="M20 20l-3.5-3.5" />
                        </svg>
                        <input
                          type="search"
                          className="glass-input"
                          placeholder="Filter symbol or company…"
                          aria-label="Filter symbol or company"
                          value={stockQuery}
                          onChange={(e) => setStockQuery(e.target.value)}
                        />
                      </div>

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
                            className={directionFilter === opt.key ? "active" : undefined}
                            aria-pressed={directionFilter === opt.key}
                            onClick={() => setDirectionFilter(opt.key)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="toolbar-right">
                      <select
                        className="glass-select"
                        value={stockSort}
                        onChange={(e) => setStockSort(e.target.value as StockSortKey)}
                        aria-label="Sort stocks"
                      >
                        <option value="flow">Flow (₹ Cr)</option>
                        <option value="change">Change %</option>
                        <option value="turnover">Turnover</option>
                      </select>
                    </div>
                  </div>

                  {visibleTileStocks.length === 0 ? (
                    <div className="empty-state" style={{ textAlign: "center", padding: "28px 16px" }}>
                      <div style={{ marginBottom: 12 }}>
                        No stocks match the current filters
                        {focusSector ? ` in ${focusSector}` : ""}.
                      </div>
                      <button
                        type="button"
                        className="glass-btn"
                        onClick={handleResetStockFilters}
                      >
                        Reset filters
                      </button>
                    </div>
                  ) : (
                    <div className="tiles-grid">
                      {displayedTileStocks.map((st) => {
                        const isPos = st.est_flow_cr >= 0;
                        const hue = symbolHue(st.symbol);
                        const monoLetters = st.symbol.replace(/[^A-Z]/g, "").slice(0, 2);
                        const barPct = Math.min(100, (Math.abs(st.est_flow_cr) / maxStockAbs) * 100);
                        return (
                          <button
                            key={st.symbol}
                            type="button"
                            className={`stock-tile glass-sub${selectedSymbol === st.symbol ? " sel" : ""}`}
                            aria-label={st.symbol}
                            onClick={() => handleTileClick(st.symbol)}
                          >
                            <div className="tile-head">
                              <div className="tile-id">
                                <span
                                  className="monogram"
                                  style={{
                                    background: `linear-gradient(135deg, hsl(${hue} 62% 46%), hsl(${(hue + 40) % 360} 66% 30%))`,
                                  }}
                                >
                                  {monoLetters}
                                </span>
                                <div style={{ minWidth: 0 }}>
                                  <div className="tile-sym">{st.symbol}</div>
                                  <div className="tile-name">{st.name || st.sector}</div>
                                </div>
                              </div>
                              <div>
                                <div className="tile-price">
                                  ₹{st.price.toLocaleString("en-IN")}
                                </div>
                                <div
                                  className={st.change_pct >= 0 ? "delta-pos" : "delta-neg"}
                                  style={{ fontSize: 11.5, textAlign: "right" }}
                                >
                                  {formatPct(st.change_pct)}
                                </div>
                              </div>
                            </div>

                            <div className="tile-mid">
                              <span className="sector-tag">{st.sector}</span>
                              <span className={`tile-flow ${isPos ? "delta-pos" : "delta-neg"}`}>
                                {formatCr(st.est_flow_cr)}
                              </span>
                            </div>

                            <div className="fl-bar">
                              <div
                                className="fl-fill"
                                style={{
                                  width: `${barPct}%`,
                                  background: isPos ? "var(--in)" : "var(--out)",
                                }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}

            {/* Institutional FII / DII Card (Placed BELOW Strongest Currents, COLLAPSED by default) */}
            <section
              className={`glass-panel card-pad col-12${instExpanded ? "" : " inst-card-collapsed"}`}
              id="fii-dii-desk"
            >
              <div className="inst-header">
                <div className="inst-title-row">
                  <div className="card-title-group">
                    <h2>FII &amp; DII Daily Buy / Sell Tracker</h2>
                    <p>
                      {institutional?.updated_at_ist
                        ? `Updated ${institutional.updated_at_ist}`
                        : "Date-wise FII/DII Cash Buy, Sell & Net Totals"}
                    </p>
                  </div>
                  {instDisplayNet !== null && (
                    <span
                      className={`net-declaration-pill ${instNetIsBuy ? "buy" : "sell"}`}
                      aria-live="polite"
                    >
                      Total Net: {instNetDirectionLabel} ({formatCr(instDisplayNet)})
                    </span>
                  )}
                </div>

                <div className="inst-actions">
                  <button
                    type="button"
                    className="glass-btn"
                    onClick={() => {
                      if (!instExpanded) {
                        setInstExpanded(true);
                        setShowLogForm(true);
                      } else {
                        setShowLogForm((v) => !v);
                      }
                    }}
                  >
                    {instExpanded && showLogForm ? "Close form" : "+ Log / Update Day"}
                  </button>
                  <button
                    type="button"
                    className="glass-btn"
                    onClick={() => fetchInstitutional(true)}
                    disabled={loadingInst}
                  >
                    {loadingInst ? "Refreshing…" : "↻ Refresh from NSE"}
                  </button>
                  <button
                    type="button"
                    className="glass-btn primary inst-collapse-btn"
                    aria-expanded={instExpanded}
                    aria-controls="inst-tracker-body"
                    onClick={() => setInstExpanded((v) => !v)}
                  >
                    <span>{instExpanded ? "Collapse" : "Expand"}</span>
                    <span className="inst-collapse-chevron" aria-hidden="true">
                      ▾
                    </span>
                  </button>
                </div>
              </div>

              {instExpanded && (
                <div id="inst-tracker-body" className="inst-body">
                  {instDisplayNet !== null && (
                    <div
                      className={`net-banner ${instNetIsBuy ? "buy" : "sell"}`}
                      role="status"
                    >
                      <div>
                        <strong className={instNetIsBuy ? "delta-pos" : "delta-neg"}>
                          Total Net: {instNetDirectionLabel}
                        </strong>
                        <span style={{ marginLeft: 8, color: "var(--ink-soft)" }}>
                          {instTotals
                            ? `Combined ${instTotals.days}-${instTotals.days === 1 ? "session" : "session"} FII (${formatCr(instTotals.fii_net)}) + DII (${formatCr(instTotals.dii_net)}) cash flow stands at ${formatCr(instDisplayNet)}.`
                            : latestDayInst
                              ? `Session ${latestDayInst.date} FII + DII combined net stands at ${formatCr(instDisplayNet)}.`
                              : ""}
                        </span>
                      </div>
                      <span className="chip">
                        {institutional?.updated_at_ist
                          ? `Updated ${institutional.updated_at_ist}`
                          : "NSE / Desk"}
                      </span>
                    </div>
                  )}

                  {showLogForm && (
                    <form className="log-form glass-sub" onSubmit={handleSaveFiiDii}>
                      <div className="form-field">
                        <label htmlFor="instDate">Date</label>
                        <input
                          id="instDate"
                          type="date"
                          className="glass-input plain"
                          value={logDate}
                          onChange={(e) => setLogDate(e.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="fiiBuy">FII Buy (₹ Cr)</label>
                        <input
                          id="fiiBuy"
                          type="number"
                          step="0.01"
                          className="glass-input plain"
                          placeholder="e.g. 14250"
                          min="0"
                          value={fiiBuyInput}
                          onChange={(e) => setFiiBuyInput(e.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="fiiSell">FII Sell (₹ Cr)</label>
                        <input
                          id="fiiSell"
                          type="number"
                          step="0.01"
                          className="glass-input plain"
                          placeholder="e.g. 12960"
                          min="0"
                          value={fiiSellInput}
                          onChange={(e) => setFiiSellInput(e.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="diiBuy">DII Buy (₹ Cr)</label>
                        <input
                          id="diiBuy"
                          type="number"
                          step="0.01"
                          className="glass-input plain"
                          placeholder="e.g. 11800"
                          min="0"
                          value={diiBuyInput}
                          onChange={(e) => setDiiBuyInput(e.target.value)}
                          required
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="diiSell">DII Sell (₹ Cr)</label>
                        <input
                          id="diiSell"
                          type="number"
                          step="0.01"
                          className="glass-input plain"
                          placeholder="e.g. 9530"
                          value={diiSellInput}
                          onChange={(e) => setDiiSellInput(e.target.value)}
                          required
                          min="0"
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="writeToken">Admin token (if configured)</label>
                        <input
                          id="writeToken"
                          type="password"
                          className="glass-input plain"
                          autoComplete="off"
                          value={writeToken}
                          onChange={(e) => setWriteToken(e.target.value)}
                        />
                      </div>
                      <div>
                        <button
                          type="submit"
                          className="glass-btn primary"
                          style={{ width: "100%", justifyContent: "center" }}
                          disabled={savingInst}
                        >
                          {savingInst ? "Saving…" : "Save Day"}
                        </button>
                      </div>
                    </form>
                  )}

                  {instActionError && (
                    <div role="alert" style={{ color: "var(--out)", fontSize: 12.5, marginBottom: 12 }}>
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
                          onClick={() => {
                            setInstExpanded(true);
                            setShowLogForm(true);
                          }}
                        >
                          Log / Update Day
                        </button>
                      )}
                    </div>
                  )}

                  {latestDayInst ? (
                    <>
                      <div className="inst-kpis">
                        <div className="inst-kpi glass-sub">
                          <div className="inst-kpi-label">FII / FPI · {latestDayInst.date}</div>
                          <div
                            className={`inst-kpi-val ${latestDayInst.fii_net >= 0 ? "delta-pos" : "delta-neg"}`}
                          >
                            {formatCr(latestDayInst.fii_net)}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--mute)", marginTop: 4 }}>
                            Buy {fmtPlainCr(latestDayInst.fii_buy)} · Sell {fmtPlainCr(latestDayInst.fii_sell)}
                          </div>
                        </div>

                        <div className="inst-kpi glass-sub">
                          <div className="inst-kpi-label">DII · {latestDayInst.date}</div>
                          <div
                            className={`inst-kpi-val ${latestDayInst.dii_net >= 0 ? "delta-pos" : "delta-neg"}`}
                          >
                            {formatCr(latestDayInst.dii_net)}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--mute)", marginTop: 4 }}>
                            Buy {fmtPlainCr(latestDayInst.dii_buy)} · Sell {fmtPlainCr(latestDayInst.dii_sell)}
                          </div>
                        </div>

                        <div className="inst-kpi glass-sub">
                          <div className="inst-kpi-label">Day Total · {latestDayInst.date}</div>
                          <div
                            className={`inst-kpi-val ${latestDayInst.total_net >= 0 ? "delta-pos" : "delta-neg"}`}
                          >
                            {formatCr(latestDayInst.total_net)}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--mute)", marginTop: 4 }}>
                            Buy {fmtPlainCr(latestDayInst.total_buy)} · Sell {fmtPlainCr(latestDayInst.total_sell)}
                          </div>
                        </div>

                        {instTotals && (
                          <div className="inst-kpi glass-sub">
                            <div className="inst-kpi-label">
                              Cumulative ({instTotals.days} {instTotals.days === 1 ? "day" : "days"})
                            </div>
                            <div
                              className={`inst-kpi-val ${instTotals.total_net >= 0 ? "delta-pos" : "delta-neg"}`}
                            >
                              {formatCr(instTotals.total_net)}
                            </div>
                            <div style={{ fontSize: 11.5, color: "var(--mute)", marginTop: 4 }}>
                              Buy {fmtPlainCr(instTotals.total_buy)} · Sell {fmtPlainCr(instTotals.total_sell)}
                            </div>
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
                                <td>
                                  <strong>{row.date}</strong>
                                </td>
                                <td>{fmtPlainCr(row.fii_buy)}</td>
                                <td>{fmtPlainCr(row.fii_sell)}</td>
                                <td className={row.fii_net >= 0 ? "delta-pos" : "delta-neg"}>
                                  {formatCr(row.fii_net)}
                                </td>
                                <td>{fmtPlainCr(row.dii_buy)}</td>
                                <td>{fmtPlainCr(row.dii_sell)}</td>
                                <td className={row.dii_net >= 0 ? "delta-pos" : "delta-neg"}>
                                  {formatCr(row.dii_net)}
                                </td>
                                <td>{fmtPlainCr(row.total_buy)}</td>
                                <td>{fmtPlainCr(row.total_sell)}</td>
                                <td className={row.total_net >= 0 ? "delta-pos" : "delta-neg"}>
                                  <strong>{formatCr(row.total_net)}</strong>
                                </td>
                                <td style={{ color: "var(--mute)", fontFamily: "var(--font-sans)" }}>
                                  {row.source || "NSE"}
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="inst-del"
                                    title={`Delete ${row.date}`}
                                    aria-label={`Delete ${row.date}`}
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
                      <div className="inst-kpis">
                        {topTurnoverProxy.map((st) => (
                          <button
                            key={st.symbol}
                            type="button"
                            className="inst-kpi glass-sub"
                            style={{ textAlign: "left", cursor: "pointer" }}
                            onClick={() => handleTileClick(st.symbol)}
                          >
                            <div className="inst-kpi-label">
                              {st.symbol} · {st.sector}
                            </div>
                            <div
                              className={`inst-kpi-val ${st.est_flow_cr >= 0 ? "delta-pos" : "delta-neg"}`}
                            >
                              {formatCr(st.est_flow_cr)}
                            </div>
                            <div style={{ fontSize: 11.5, color: "var(--mute)", marginTop: 4 }}>
                              Turnover ₹{st.traded_value_cr.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="deals-grid" id="deals-section">
                    <DealsTable
                      title="Nifty 50 bulk deals"
                      deals={institutional?.bulk_deals ?? []}
                      emptyText="No Nifty 50 bulk deals reported in the latest NSE feed."
                    />
                    <DealsTable
                      title="Nifty 50 block deals"
                      deals={institutional?.block_deals ?? []}
                      emptyText="No Nifty 50 block deals reported in the latest NSE feed."
                    />
                  </div>
                </div>
              )}
            </section>
          </div>

          <footer className="footer-note glass-sub">
            <span>
              Quotes via {snapshot?.source || "backend stream"} · {stocks.length} constituents in{" "}
              {selectedIndexMeta.label} ({activeTimeframeLabel.toLowerCase()}).
            </span>
            <span>current · Institutional Money Flow &amp; Market Pulse</span>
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
        </main>
      </div>
    </>
  );
}
