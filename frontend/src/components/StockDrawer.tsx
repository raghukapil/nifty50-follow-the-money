import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AdvisorMetricRow,
  AdvisorVerdict,
  DealRecord,
  StockAnalysisData,
  StockChartData,
  StockFlow,
  SwingTrade,
  SwingTradesData,
} from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";
import StockPriceChart, { type ChartBarInterval, type ChartTimeframe } from "./StockPriceChart";
import {
  DealsVisualSummary,
  FinancialTrendChart,
  ScorePillarsVisual,
  SectorPeersChart,
  ShareholdingVisual,
  SwotMatrix,
} from "./StockVisuals";

interface StockDrawerProps {
  stock: StockFlow | null;
  quoteSource?: string;
  quoteUpdatedAt?: string;
  timeframeLabel?: string;
  onSelectSymbol?: (symbol: string) => void;
  onClose: () => void;
}

type ResearchTabKey =
  | "valuation"
  | "growth_quality"
  | "balance_sheet"
  | "flow_technicals"
  | "deals_disclosures"
  | "red_flags_catalysts";

type DealKindFilter = "ALL" | "BULK" | "BLOCK" | "INSIDER" | "SAST";

const API_BASE = (import.meta.env.VITE_API_BASE || "http://localhost:8000").replace(/\/+$/, "");

const CHART_TIMEFRAMES: ReadonlyArray<{ key: ChartTimeframe; label: string; windowLabel: string }> = [
  { key: "5y", label: "5Y", windowLabel: "5 years" },
  { key: "1y", label: "1Y", windowLabel: "1 year" },
  { key: "6m", label: "6M", windowLabel: "6 months" },
  { key: "3m", label: "3M", windowLabel: "3 months" },
  { key: "1w", label: "1W", windowLabel: "1 week" },
];

const BAR_INTERVALS: ReadonlyArray<{
  key: ChartBarInterval;
  label: string;
  shortLabel: string;
  requires1W: boolean;
}> = [
  { key: "1m", label: "1 min", shortLabel: "1m", requires1W: true },
  { key: "5m", label: "5 min", shortLabel: "5m", requires1W: true },
  { key: "15m", label: "15 min", shortLabel: "15m", requires1W: true },
  { key: "1h", label: "1 hour", shortLabel: "1h", requires1W: false },
  { key: "1d", label: "1 day", shortLabel: "1D", requires1W: false },
];

const SUB_DAY_BARS = new Set<ChartBarInterval>(["1m", "5m", "15m"]);

const RESEARCH_TABS: ReadonlyArray<{ key: ResearchTabKey; label: string }> = [
  { key: "valuation", label: "Valuation" },
  { key: "growth_quality", label: "Growth & Quality" },
  { key: "balance_sheet", label: "Balance Sheet & Cash" },
  { key: "flow_technicals", label: "Flow & Technicals" },
  { key: "deals_disclosures", label: "Deals & Disclosures" },
  { key: "red_flags_catalysts", label: "Red Flags & Catalysts" },
];

function verdictTone(verdict?: AdvisorVerdict): "is-invest" | "is-hold" | "is-sell" {
  if (verdict === "INVEST") return "is-invest";
  if (verdict === "SELL / EXIT") return "is-sell";
  return "is-hold";
}

function signalClass(signal: AdvisorMetricRow["signal"]): string {
  if (signal === "INVEST") return "is-invest";
  if (signal === "SELL") return "is-sell";
  if (signal === "HOLD") return "is-hold";
  return "is-neutral";
}

function formatNum(val: number | null | undefined, digits = 2, suffix = ""): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return `${val.toFixed(digits)}${suffix}`;
}

function formatSignedPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(digits)}%`;
}

function formatAlignment(raw: string | null | undefined): string {
  if (!raw) return "—";
  return raw.replace(/_/g, " ");
}

function dealVal(deal: Record<string, unknown>, keys: string[]): string {
  const found = keys.map((k) => deal[k]).find((v) => v !== undefined && v !== null && v !== "");
  return found === undefined ? "—" : String(found);
}

function formatDealQty(val: unknown): string {
  if (val === undefined || val === null || val === "") return "—";
  const num = Number(String(val).replace(/,/g, ""));
  return Number.isFinite(num) ? Math.round(num).toLocaleString("en-IN") : String(val);
}

function formatDealPrice(val: unknown): string {
  if (val === undefined || val === null || val === "") return "—";
  const num = Number(String(val).replace(/,/g, ""));
  return Number.isFinite(num) ? formatPrice(num) : String(val);
}

function formatSwingDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "2-digit",
  });
}

function SwingRiskRewardBar({ entry, stop, target }: { entry: number; stop: number; target?: number | null }) {
  const risk = Math.abs(entry - stop);
  const reward = target != null ? Math.abs(target - entry) : null;
  if (!reward || risk <= 0) return null;
  const total = risk + reward;
  return (
    <div className="swing-rr-wrap">
      <div className="swing-rr-track" aria-hidden="true">
        <i className="is-risk" style={{ width: `${(risk / total) * 100}%` }} />
        <i className="is-reward" style={{ width: `${(reward / total) * 100}%` }} />
      </div>
      <div className="swing-rr-labels">
        <span className="dn">Risk ₹{risk.toFixed(1)} ({((risk / entry) * 100).toFixed(1)}%)</span>
        <strong>1 : {(reward / risk).toFixed(1)}</strong>
        <span className="up">Reward ₹{reward.toFixed(1)} ({((reward / entry) * 100).toFixed(1)}%)</span>
      </div>
    </div>
  );
}

type FootballPinKey = "bear" | "fair" | "bull" | "cmp";

interface FootballPinDescriptor {
  key: FootballPinKey;
  label: string;
  shortLabel: string;
  value: number;
  className: string;
  accentColor: string;
  vsCmpPct: number;
  summary: string;
}

function ValuationFootballField({
  price,
  bear,
  fair,
  bull,
  marginOfSafetyPct,
}: {
  price: number;
  bear: number | null;
  fair: number | null;
  bull: number | null;
  marginOfSafetyPct?: number | null;
}) {
  const [activePin, setActivePin] = useState<FootballPinKey | null>(null);

  if (fair == null && bear == null && bull == null) return null;
  const values = [price, bear, fair, bull].filter((v): v is number => v != null && v > 0);
  if (values.length < 2) return null;

  const minVal = Math.min(...values) * 0.94;
  const maxVal = Math.max(...values) * 1.06;
  const span = Math.max(maxVal - minVal, 1);
  const pos = (v: number) => Math.min(100, Math.max(0, ((v - minVal) / span) * 100));

  const bandMin = bear != null && bull != null ? Math.min(bear, bull) : bear;
  const bandMax = bear != null && bull != null ? Math.max(bear, bull) : bull;
  const bandPosPct =
    bandMin != null && bandMax != null && bandMax > bandMin
      ? Math.round(((price - bandMin) / (bandMax - bandMin)) * 100)
      : null;

  const pins: FootballPinDescriptor[] = [];
  if (bear != null && bear > 0) {
    const pct = ((bear - price) / Math.max(price, 0.01)) * 100;
    pins.push({
      key: "bear",
      label: "Bear Case",
      shortLabel: "Bear",
      value: bear,
      className: "is-bear",
      accentColor: "var(--out)",
      vsCmpPct: pct,
      summary: pct <= 0 ? "Downside stress valuation buffer" : "Even stress case sits above CMP",
    });
  }
  if (fair != null && fair > 0) {
    const pct = ((fair - price) / Math.max(price, 0.01)) * 100;
    const mosText =
      marginOfSafetyPct != null ? ` · MoS ${formatSignedPct(marginOfSafetyPct)}` : "";
    pins.push({
      key: "fair",
      label: "Base Fair Value",
      shortLabel: "FV",
      value: fair,
      className: "is-fair",
      accentColor: "var(--in)",
      vsCmpPct: pct,
      summary:
        (fair >= price ? "Intrinsic base-case upside" : "Trading above base intrinsic value") +
        mosText,
    });
  }
  if (bull != null && bull > 0) {
    const pct = ((bull - price) / Math.max(price, 0.01)) * 100;
    pins.push({
      key: "bull",
      label: "Bull Case",
      shortLabel: "Bull",
      value: bull,
      className: "is-bull",
      accentColor: "var(--hi)",
      vsCmpPct: pct,
      summary: "Optimistic execution & multiple re-rating target",
    });
  }
  pins.push({
    key: "cmp",
    label: "Current Market Price",
    shortLabel: "CMP",
    value: price,
    className: "is-cmp",
    accentColor: "var(--ink)",
    vsCmpPct: 0,
    summary:
      bandPosPct != null
        ? `${bandPosPct}% across Bear–Bull valuation band`
        : "Live market reference price",
  });

  const selectedPin = pins.find((p) => p.key === activePin) ?? null;
  const clampedTooltipLeft = selectedPin
    ? Math.min(84, Math.max(16, pos(selectedPin.value)))
    : 50;

  return (
    <div className="valuation-football-field">
      <div className="valuation-ff-head">
        <strong>Intrinsic Valuation Range (Bear · CMP · Fair Value · Bull)</strong>
        {fair != null && (
          <span className={fair >= price ? "up" : "dn"}>
            Base Fair Value {formatPrice(fair)} ({formatSignedPct(((fair - price) / Math.max(price, 0.01)) * 100)})
          </span>
        )}
      </div>
      <div className="valuation-ff-track" style={{ position: "relative" }}>
        {bandMin != null && bandMax != null && (
          <div
            className="valuation-ff-band"
            style={{ left: `${pos(bandMin)}%`, width: `${Math.max(2, pos(bandMax) - pos(bandMin))}%` }}
          />
        )}
        {pins.map((pin) => {
          const isActive = activePin === pin.key;
          return (
            <button
              key={pin.key}
              type="button"
              className={`valuation-ff-pin ${pin.className}${isActive ? " is-active" : ""}`}
              style={{
                left: `${pos(pin.value)}%`,
                padding: 0,
                appearance: "none",
                cursor: "pointer",
                zIndex: isActive ? 5 : pin.key === "cmp" ? 3 : 2,
                transform: isActive
                  ? "translate(-50%, -50%) scale(1.38)"
                  : "translate(-50%, -50%)",
                boxShadow: isActive
                  ? `0 0 0 5px color-mix(in srgb, ${pin.accentColor} 24%, transparent)`
                  : undefined,
                transition: "transform 160ms ease, box-shadow 160ms ease",
              }}
              aria-label={`${pin.label} ${formatPrice(pin.value)}${pin.key !== "cmp" ? `, ${formatSignedPct(pin.vsCmpPct)} vs CMP` : ""}`}
              onMouseEnter={() => setActivePin(pin.key)}
              onMouseLeave={() => setActivePin((prev) => (prev === pin.key ? null : prev))}
              onFocus={() => setActivePin(pin.key)}
              onBlur={() => setActivePin((prev) => (prev === pin.key ? null : prev))}
            >
              <i>{pin.shortLabel} {formatPrice(pin.value)}</i>
            </button>
          );
        })}

        {selectedPin && (
          <div
            className="chart-tooltip"
            role="tooltip"
            style={{
              position: "absolute",
              left: `${clampedTooltipLeft}%`,
              bottom: "calc(100% + 22px)",
              transform: "translateX(-50%)",
              minWidth: 190,
              zIndex: 10,
              pointerEvents: "none",
              padding: "7px 10px",
              borderRadius: 10,
              border: "1px solid var(--glass-border, var(--line))",
              background: "var(--glass-bg-strong, var(--panel))",
              backdropFilter: "blur(14px)",
              boxShadow: "0 10px 26px rgba(0, 0, 0, 0.24)",
              fontSize: 11,
              lineHeight: 1.4,
              whiteSpace: "nowrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <strong style={{ color: selectedPin.accentColor }}>{selectedPin.label}</strong>
              <strong style={{ fontVariantNumeric: "tabular-nums" }}>{formatPrice(selectedPin.value)}</strong>
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 2, color: "var(--mute)" }}>
              <span>{selectedPin.key === "cmp" ? "Live reference" : "vs CMP"}</span>
              <span className={selectedPin.key === "cmp" ? "" : selectedPin.vsCmpPct >= 0 ? "up" : "dn"} style={{ fontWeight: 700 }}>
                {selectedPin.key === "cmp"
                  ? bandPosPct != null
                    ? `${bandPosPct}% in band`
                    : "CMP"
                  : formatSignedPct(selectedPin.vsCmpPct)}
              </span>
            </div>
          </div>
        )}
      </div>

      <div
        className="valuation-ff-readout"
        role="status"
        aria-live="polite"
        style={{
          marginTop: 14,
          padding: "7px 11px",
          borderRadius: 10,
          border: "1px solid var(--glass-border, var(--line))",
          background: "var(--glass-bg, var(--bg2))",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          fontSize: 11.5,
          color: "var(--mute)",
          transition: "border-color 160ms ease, background 160ms ease",
        }}
      >
        {selectedPin ? (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "var(--ink)" }}>
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: selectedPin.accentColor,
                  display: "inline-block",
                }}
              />
              <strong>{selectedPin.label}</strong>
              <strong style={{ fontVariantNumeric: "tabular-nums" }}>{formatPrice(selectedPin.value)}</strong>
              {selectedPin.key !== "cmp" && (
                <span className={selectedPin.vsCmpPct >= 0 ? "up" : "dn"} style={{ fontWeight: 700 }}>
                  ({formatSignedPct(selectedPin.vsCmpPct)} vs CMP)
                </span>
              )}
            </span>
            <span>{selectedPin.summary}</span>
          </>
        ) : (
          <>
            <span>Hover or focus Bear, CMP, FV, or Bull pins to inspect scenario targets</span>
            {bandMin != null && bandMax != null && (
              <span style={{ fontVariantNumeric: "tabular-nums" }}>
                Band: <strong style={{ color: "var(--ink)" }}>{formatPrice(bandMin)}</strong> –{" "}
                <strong style={{ color: "var(--ink)" }}>{formatPrice(bandMax)}</strong>
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function MetricCard({ row }: { row: AdvisorMetricRow; key?: string }) {
  return (
    <article className="research-metric-card">
      <div className="research-metric-top">
        <span className="research-metric-label">{row.label}</span>
        <div className="research-metric-badges">
          <span className={`research-source-tag is-${(row.source || "LIVE").toLowerCase()}`}>{row.source}</span>
          <span className={`research-signal-pill ${signalClass(row.signal)}`}>{row.signal}</span>
        </div>
      </div>
      <strong className="research-metric-value">{row.value}</strong>
      <div className="research-metric-bench">Target / Rule: {row.benchmark}</div>
      {row.note && <p className="research-metric-note">{row.note}</p>}
    </article>
  );
}

export default function StockDrawer({ stock, quoteSource, quoteUpdatedAt, timeframeLabel = "today", onSelectSymbol, onClose }: StockDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>("1w");
  const [barInterval, setBarInterval] = useState<ChartBarInterval>("15m");
  const [chartData, setChartData] = useState<StockChartData | null>(null);
  const [analysis, setAnalysis] = useState<StockAnalysisData | null>(null);
  const [analysisStatus, setAnalysisStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisAttempt, setAnalysisAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<ResearchTabKey>("valuation");
  const [dealFilter, setDealFilter] = useState<DealKindFilter>("ALL");
  const [showSwotQuick, setShowSwotQuick] = useState(false);
  const [refreshingDeals, setRefreshingDeals] = useState(false);
  const [showExtraTechnicalCards, setShowExtraTechnicalCards] = useState(false);

  const [swingEnabled, setSwingEnabled] = useState(false);
  const [swingStrat, setSwingStrat] = useState("VCP tightening break");
  const [swingExit, setSwingExit] = useState("rr3_40");
  const [swingData, setSwingData] = useState<SwingTradesData | null>(null);
  const [swingStatus, setSwingStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [hoveredTradeTs, setHoveredTradeTs] = useState<number | null>(null);
  const [focusTradeRequest, setFocusTradeRequest] = useState<{ tIn: number; nonce: number } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (stock && dialog && !dialog.open && dialog.isConnected) dialog.showModal();
    if (!stock && dialog?.open) dialog.close();
  }, [stock]);

  useEffect(() => {
    setChartData(null);
    setAnalysis(null);
    setAnalysisError(null);
    setActiveTab("valuation");
    setDealFilter("ALL");
    setChartTimeframe("1w");
    setBarInterval("15m");
    setSwingData(null);
    setSwingStatus("idle");
    setHoveredTradeTs(null);
    setFocusTradeRequest(null);
    setShowExtraTechnicalCards(false);
  }, [stock?.symbol]);

  useEffect(() => {
    if (!swingEnabled || !stock?.symbol) return;
    let active = true;
    const controller = new AbortController();
    setSwingStatus("loading");
    const params = new URLSearchParams({ strat: swingStrat, exit: swingExit });
    fetch(`${API_BASE}/api/stocks/${encodeURIComponent(stock.symbol)}/swing?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const detail = await res.json().catch(() => null);
          throw new Error(detail?.detail || `Swing system unavailable (${res.status}).`);
        }
        return res.json() as Promise<SwingTradesData>;
      })
      .then((data) => {
        if (!active) return;
        setSwingData(data);
        setSwingStatus("ready");
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setSwingStatus("error");
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [swingEnabled, stock?.symbol, swingStrat, swingExit]);

  useEffect(() => {
    if (!stock?.symbol) {
      setAnalysisStatus("idle");
      return;
    }
    let active = true;
    const controller = new AbortController();
    setAnalysisStatus("loading");
    setAnalysisError(null);

    fetch(`${API_BASE}/api/stocks/${encodeURIComponent(stock.symbol)}/analysis`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.detail || `Advisor analysis unavailable (${response.status}).`);
        }
        return response.json() as Promise<StockAnalysisData>;
      })
      .then((data) => {
        if (!active) return;
        setAnalysis(data);
        setAnalysisStatus("ready");
      })
      .catch((err: unknown) => {
        if (active && !controller.signal.aborted) {
          setAnalysisError(err instanceof Error ? err.message : "Advisor scoring endpoint is unavailable right now.");
          setAnalysisStatus("error");
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [stock?.symbol, analysisAttempt]);

  const dayPosition = stock
    ? Math.min(100, Math.max(0, ((stock.price - stock.day_low) / Math.max(stock.day_high - stock.day_low, 0.01)) * 100))
    : 0;
  const yearPosition = stock
    ? Math.min(100, Math.max(0, ((stock.price - stock.w52_low) / Math.max(stock.w52_high - stock.w52_low, 0.01)) * 100))
    : 0;
  const change = stock ? stock.price - stock.prev_close : 0;
  const isPositive = change >= 0;
  const changeLabel = `${change > 0 ? "+" : change < 0 ? "−" : ""}₹${Math.abs(change).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const updatedLabel = useMemo(() => {
    if (!quoteUpdatedAt) return "Update time unavailable";
    const date = new Date(quoteUpdatedAt);
    return Number.isNaN(date.getTime())
      ? quoteUpdatedAt
      : `${date.toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short", hour12: false, timeZone: "Asia/Kolkata" })} IST`;
  }, [quoteUpdatedAt]);

  const bulkList: DealRecord[] = useMemo(
    () => (analysis?.bulk_deals ?? []).map((d) => ({ ...d, kind: String(d.kind || "BULK") } as DealRecord)),
    [analysis?.bulk_deals],
  );
  const blockList: DealRecord[] = useMemo(
    () => (analysis?.block_deals ?? []).map((d) => ({ ...d, kind: String(d.kind || "BLOCK") } as DealRecord)),
    [analysis?.block_deals],
  );
  const insiderList: DealRecord[] = useMemo(
    () => (analysis?.insider_deals ?? []).map((d) => ({ ...d, kind: String(d.kind || "INSIDER") })),
    [analysis?.insider_deals],
  );
  const sastList: DealRecord[] = useMemo(
    () => (analysis?.sast_deals ?? []).map((d) => ({ ...d, kind: String(d.kind || "SAST") })),
    [analysis?.sast_deals],
  );
  const unifiedDeals = useMemo(() => {
    const all = [...blockList, ...bulkList, ...insiderList, ...sastList];
    return all.sort((a, b) => String(b.date || b.tradeDate || "").localeCompare(String(a.date || a.tradeDate || "")));
  }, [blockList, bulkList, insiderList, sastList]);

  const filteredDeals = useMemo(() => {
    if (dealFilter === "ALL") return unifiedDeals;
    return unifiedDeals.filter((d) => String(d.kind || "").toUpperCase() === dealFilter);
  }, [unifiedDeals, dealFilter]);

  if (!stock) return null;

  const tech = chartData?.technical_summary ?? null;
  const levels = analysis?.levels ?? null;
  const rvol = levels?.rvol ?? tech?.rvol ?? null;
  const atr14 = levels?.atr14 ?? tech?.atr14 ?? null;
  const atrPct = levels?.atr_pct ?? tech?.atr_pct ?? null;
  const rsi14 = levels?.rsi14 ?? tech?.rsi14 ?? null;
  const cmf20 = levels?.cmf20 ?? tech?.cmf20 ?? null;
  const riskReward = analysis?.playbook?.risk_reward ?? tech?.risk_reward ?? null;
  const maAlignment = levels?.ma_alignment ?? tech?.ma_alignment ?? null;
  const crossState = levels?.cross_state ?? tech?.cross_state ?? null;
  const slope200 = levels?.slope_200_pct ?? tech?.slope_200_pct ?? null;
  const drawdown52w =
    levels?.drawdown_52w_pct ??
    tech?.drawdown_52w_pct ??
    (stock.w52_high > 0 ? ((stock.price - stock.w52_high) / stock.w52_high) * 100 : null);

  const tabRows = analysis?.tabs?.[activeTab === "deals_disclosures" ? "flow_technicals" : activeTab] ?? [];
  const dealCount = unifiedDeals.length;

  const handleToggleSwing = () => {
    setSwingEnabled((prev) => {
      const next = !prev;
      if (next) {
        if (barInterval !== "1d") setBarInterval("1d");
        if (chartTimeframe === "1w" || chartTimeframe === "3m") setChartTimeframe("1y");
      }
      return next;
    });
  };

  const handleRefreshDeals = async () => {
    if (!stock?.symbol || refreshingDeals) return;
    setRefreshingDeals(true);
    try {
      const res = await fetch(`${API_BASE}/api/stocks/${encodeURIComponent(stock.symbol)}/deals?refresh=true`);
      if (res.ok) {
        const fresh = await res.json();
        setAnalysis((prev) =>
          prev
            ? {
                ...prev,
                bulk_deals: fresh.bulk_deals ?? prev.bulk_deals,
                block_deals: fresh.block_deals ?? prev.block_deals,
                insider_deals: fresh.insider_deals ?? prev.insider_deals,
                sast_deals: fresh.sast_deals ?? prev.sast_deals,
              }
            : prev,
        );
      }
    } catch {
      // Ignore refresh errors silently
    } finally {
      setRefreshingDeals(false);
    }
  };

  const handleFocusTrade = (t: SwingTrade) => {
    if (barInterval !== "1d") setBarInterval("1d");
    // Ensure 5y window if trade is older than 1 year
    const ageDays = (Date.now() / 1000 - t.t_in) / 86400;
    if (ageDays > 330 && chartTimeframe !== "5y") {
      setChartTimeframe("5y");
    } else if (chartTimeframe === "1w" || chartTimeframe === "3m") {
      setChartTimeframe("1y");
    }
    setFocusTradeRequest((prev) => ({ tIn: t.t_in, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const handleTimeframeSelect = (nextTf: ChartTimeframe) => {
    setChartTimeframe(nextTf);
    if (nextTf !== "1w" && SUB_DAY_BARS.has(barInterval)) {
      setBarInterval("1d");
    }
  };

  const handleBarIntervalSelect = (nextBar: ChartBarInterval) => {
    setBarInterval(nextBar);
    if (SUB_DAY_BARS.has(nextBar) && chartTimeframe !== "1w") {
      setChartTimeframe("1w");
    }
  };

  const activeTfMeta = CHART_TIMEFRAMES.find((item) => item.key === chartTimeframe) ?? CHART_TIMEFRAMES[1];
  const activeBarMeta = BAR_INTERVALS.find((item) => item.key === barInterval) ?? BAR_INTERVALS[4];
  const chartSubtitle = `${activeBarMeta.shortLabel} bars · ${activeTfMeta.label} window (${activeTfMeta.windowLabel}) · moving averages, support & resistance`;

  return (
    <dialog
      ref={dialogRef}
      className="stock-modal"
      aria-labelledby="stock-modal-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {/* Band 1: Sticky Identity & Quote Header */}
      <header className="stock-modal-header">
        <div className="stock-modal-identity">
          <span className="stock-modal-mark" aria-hidden="true">{stock.symbol.slice(0, 2)}</span>
          <div className="stock-modal-company">
            <div className="stock-modal-symbol-row">
              <h2 id="stock-modal-title">{stock.symbol}</h2>
              <span className="stock-sector-tag">{stock.sector}</span>
              {analysis && (
                <span className="stock-sector-mode-tag">
                  {analysis.sector_mode === "BANK_FINANCIALS" ? "Bank / NBFC Mode" : "Corporate Mode"}
                </span>
              )}
            </div>
            <p>{stock.name}</p>
          </div>
        </div>
        <div className="stock-modal-quote">
          <strong>{formatPrice(stock.price)}</strong>
          <span className={isPositive ? "up" : "dn"}>
            {changeLabel} ({formatPct(stock.change_pct)}) {timeframeLabel}
          </span>
        </div>
        <button type="button" className="stock-modal-close" onClick={onClose} aria-label="Close stock details" autoFocus>
          ×
        </button>
      </header>

      {/* Band 2: Action Verdict Banner */}
      <section className={`stock-verdict-banner ${analysis ? verdictTone(analysis.verdict) : ""}`} aria-label="Investment decision verdict" aria-live="polite">
        {analysisStatus === "loading" && !analysis ? (
          <div className="stock-verdict-state">
            <span className="status-dot is-live" aria-hidden="true" />
            <span>Computing fundamental, technical &amp; institutional verdict for {stock.symbol}…</span>
          </div>
        ) : analysisStatus === "error" && !analysis ? (
          <div className="stock-verdict-state is-error">
            <span>{analysisError || "Advisor scoring endpoint is unavailable right now"} — showing live price &amp; chart data below.</span>
            <button type="button" onClick={() => setAnalysisAttempt((v) => v + 1)}>Retry analysis</button>
          </div>
        ) : analysis ? (
          <>
            <div className="stock-verdict-kpis">
              <div className="verdict-kpi-block">
                <div className="verdict-pill-row">
                  <span className={`verdict-pill ${verdictTone(analysis.verdict)}`}>{analysis.verdict}</span>
                  <span className="verdict-horizon-tag">3–5Y Horizon</span>
                </div>
                <div className="verdict-kpi-sub">{analysis.verdict_subtitle}</div>
              </div>

              <div className="verdict-kpi-block">
                <span className="verdict-kpi-label">3–5Y Potential</span>
                <strong className="verdict-kpi-num">{Math.round(analysis.scores.potential)}<span>/100</span></strong>
                <div className="verdict-score-track" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, Math.max(0, analysis.scores.potential))}%` }} />
                </div>
                <div className="verdict-kpi-sub">
                  3–5Y Outperform Prob: {Math.round(analysis.scores.potential)}% · Fund {analysis.scores.fundamental != null ? Math.round(analysis.scores.fundamental) : "—"} · Tech {Math.round(analysis.scores.technical)}
                </div>
              </div>

              <div className="verdict-kpi-block">
                <span className="verdict-kpi-label">Fair Value &amp; Upside</span>
                <strong className="verdict-kpi-num">
                  {analysis.valuation_summary.fair_value != null
                    ? formatPrice(analysis.valuation_summary.fair_value)
                    : "Pending Fundamentals"}
                </strong>
                <div className="verdict-kpi-sub">
                  {analysis.valuation_summary.upside_pct != null ? (
                    <span className={analysis.valuation_summary.upside_pct >= 0 ? "up" : "dn"}>
                      Upside {formatSignedPct(analysis.valuation_summary.upside_pct)} · MoS {formatSignedPct(analysis.valuation_summary.margin_of_safety_pct)}
                    </span>
                  ) : (
                    "Technical & flow scoring active"
                  )}
                </div>
              </div>

              <div className="verdict-kpi-block">
                <span className="verdict-kpi-label">Risk &amp; Catalyst</span>
                <strong className={`verdict-risk-badge is-${(analysis.valuation_summary?.risk_rating || "MODERATE").toLowerCase()}`}>
                  {analysis.valuation_summary?.risk_rating ?? "MODERATE"}
                </strong>
                <div className="verdict-kpi-sub">
                  Beta {formatNum(analysis.valuation_summary.beta, 2)} · Earnings{" "}
                  {analysis.valuation_summary.days_to_earnings != null
                    ? `${analysis.valuation_summary.days_to_earnings}d`
                    : "—"}
                </div>
              </div>
            </div>

            <p className="stock-verdict-thesis">{analysis.thesis}</p>

            <ScorePillarsVisual
              potential={analysis.scores.potential}
              fundamental={analysis.scores.fundamental}
              technical={analysis.scores.technical}
              pillars={analysis.score_pillars}
              onSelectPillar={(tabKey) => {
                setActiveTab(tabKey as ResearchTabKey);
                document.getElementById(`research-tab-${tabKey}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }}
            />

            {analysis.swot && (
              <div className="visual-swot-toggle-wrap">
                <button
                  type="button"
                  className="deals-link-btn"
                  onClick={() => setShowSwotQuick((v) => !v)}
                >
                  {showSwotQuick ? "Hide SWOT Snapshot ▲" : "View SWOT Snapshot ▼"}
                </button>
                {showSwotQuick && <SwotMatrix swot={analysis.swot} />}
              </div>
            )}

            {analysis.override_alert && (
              <div className="stock-override-alert" role="alert">
                <strong>HARD OVERRIDE:</strong> {analysis.override_alert}
              </div>
            )}
          </>
        ) : null}
      </section>

      {/* Band 3: Buy / Average / Sell Action Playbook */}
      {analysis && (
        <section className="stock-playbook-grid" aria-label="Buy, average-down, and sell playbook">
          <article className="playbook-card is-entry">
            <div className="playbook-card-head">
              <h3>1. Ideal Entry (INVEST)</h3>
              {riskReward != null && (
                <span className={`playbook-tag ${riskReward >= 2 ? "is-in" : "is-hi"}`}>
                  R:R {riskReward.toFixed(1)} : 1
                </span>
              )}
            </div>
            <div className="stock-info-row"><span>Entry zone</span><strong>{analysis.playbook.entry_zone}</strong></div>
            <div className="stock-info-row"><span>Breakout trigger</span><strong>{analysis.playbook.breakout_trigger}</strong></div>
            <div className="stock-info-row">
              <span>Targets (R1 / FV)</span>
              <strong>
                {analysis.playbook.target_r1 != null ? formatPrice(analysis.playbook.target_r1) : "—"} /{" "}
                {analysis.playbook.target_fair_value != null ? formatPrice(analysis.playbook.target_fair_value) : "—"}
              </strong>
            </div>
            <div className="stock-info-row"><span>Tranche &amp; cap</span><strong>{analysis.playbook.tranche_plan} · {analysis.playbook.portfolio_cap}</strong></div>
            {analysis.playbook.position_size && (
              <>
                <div className="stock-info-row">
                  <span>Position size (example)</span>
                  <strong>
                    {analysis.playbook.position_size.qty} shares × {formatPrice(analysis.playbook.position_size.entry)}
                  </strong>
                </div>
                <div className="stock-info-row">
                  <span>Cash deployed</span>
                  <strong>{formatPrice(analysis.playbook.position_size.position_value)}</strong>
                </div>
                <div className="stock-info-row">
                  <span>Capital at risk (if stopped out)</span>
                  <strong className="dn">
                    {formatPrice(analysis.playbook.position_size.capital_at_risk)}
                    <small style={{ marginLeft: 5, fontWeight: 500, opacity: 0.8 }}>
                      (budget {formatPrice(analysis.playbook.position_size.risk_budget)} · {analysis.playbook.position_size.risk_pct}% of {formatPrice(analysis.playbook.position_size.capital)})
                    </small>
                  </strong>
                </div>
                <div className="stock-info-row">
                  <span>Cash remaining (not deployed)</span>
                  <strong>{formatPrice(analysis.playbook.position_size.cash_remaining)}</strong>
                </div>
                <p className="playbook-rule-note">
                  Sized from {analysis.playbook.position_size_entry_label} {formatPrice(analysis.playbook.position_size.entry)} with
                  stop {formatPrice(analysis.playbook.position_size.stop)} ({formatPrice(analysis.playbook.position_size.risk_per_share)}/share at risk).
                  Cash deployed is not the amount at risk — only {formatPrice(analysis.playbook.position_size.capital_at_risk)} is
                  lost if the stop is hit.
                  {analysis.playbook.position_size.warning ? ` ${analysis.playbook.position_size.warning}` : ""}
                </p>
              </>
            )}
          </article>

          <article className="playbook-card is-avg">
            <div className="playbook-card-head">
              <h3>2. Average-Down Guardrail</h3>
              <span className={`playbook-tag ${analysis.playbook.averaging.eligible ? "is-in" : "is-out"}`}>
                {analysis.playbook.averaging.status_label} ({analysis.playbook.averaging.passed_count}/{analysis.playbook.averaging.total_count})
              </span>
            </div>
            <ul className="playbook-gates-list">
              {(analysis.playbook?.averaging?.gates ?? []).map((gate) => (
                <li key={gate.id} className={gate.passed ? "is-pass" : "is-fail"}>
                  <span className="gate-icon" aria-hidden="true">{gate.passed ? "✓" : "✗"}</span>
                  <div>
                    <strong>{gate.label}</strong>
                    <small>{gate.detail}</small>
                  </div>
                </li>
              ))}
            </ul>
          </article>

          <article className="playbook-card is-exit">
            <div className="playbook-card-head">
              <h3>3. Stop-Loss &amp; Trim (SELL)</h3>
              <span className="playbook-tag is-out">
                Stop {analysis.playbook.hard_stop != null ? formatPrice(analysis.playbook.hard_stop) : "—"}
              </span>
            </div>
            <div className="stock-info-row">
              <span>Hard stop</span>
              <strong className="dn">
                {analysis.playbook.hard_stop != null ? (
                  <>
                    {formatPrice(analysis.playbook.hard_stop)}
                    {stock.price > 0 && (
                      <small style={{ marginLeft: 5, fontWeight: 500, opacity: 0.8 }}>
                        ({formatSignedPct(((analysis.playbook.hard_stop - stock.price) / stock.price) * 100)})
                      </small>
                    )}
                  </>
                ) : "—"}
              </strong>
            </div>
            <p className="playbook-rule-note">{analysis.playbook.hard_stop_rule}</p>
            <div className="stock-info-row">
              <span>Regime stop</span>
              <strong>
                {analysis.playbook.regime_stop != null ? (
                  <>
                    {formatPrice(analysis.playbook.regime_stop)}
                    {stock.price > 0 && (
                      <small style={{ marginLeft: 5, fontWeight: 500, color: "var(--mute)" }}>
                        ({formatSignedPct(((analysis.playbook.regime_stop - stock.price) / stock.price) * 100)})
                      </small>
                    )}
                  </>
                ) : "—"}
              </strong>
            </div>
            <p className="playbook-rule-note">{analysis.playbook.regime_stop_rule}</p>
            <div className="stock-info-row">
              <span>Trim trigger</span>
              <strong>
                {analysis.playbook.trailing_trim_price != null ? (
                  <>
                    {formatPrice(analysis.playbook.trailing_trim_price)}
                    {stock.price > 0 && (
                      <small style={{ marginLeft: 5, fontWeight: 500, color: "var(--mute)" }}>
                        ({formatSignedPct(((analysis.playbook.trailing_trim_price - stock.price) / stock.price) * 100)})
                      </small>
                    )}
                  </>
                ) : "—"}
              </strong>
            </div>
            <p className="playbook-rule-note">{analysis.playbook.trailing_trim_rule}</p>
          </article>
        </section>
      )}

      {/* Band 4: 2-Column Interactive Chart + Live Levels Rail */}
      <div className="stock-modal-layout">
        <section className="stock-modal-chart-panel" aria-label="Stock price chart">
          <div className="stock-modal-section-head">
            <div>
              <h3>Price chart</h3>
              <p>{chartSubtitle}</p>
            </div>
            <div className="stock-chart-head-controls">
              <div className="stock-chart-timeframes" role="group" aria-label="Chart range">
                {CHART_TIMEFRAMES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`chart-tf-btn ${chartTimeframe === item.key ? "is-active" : ""}`}
                    aria-pressed={chartTimeframe === item.key}
                    onClick={() => handleTimeframeSelect(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <select
                aria-label="Bar interval"
                className="chart-bar-select"
                value={barInterval}
                onChange={(event) => handleBarIntervalSelect(event.target.value as ChartBarInterval)}
              >
                {BAR_INTERVALS.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
              <span className="stock-chart-source">NSE:{stock.symbol}</span>
            </div>
          </div>
          <StockPriceChart
            symbol={stock.symbol}
            timeframe={chartTimeframe}
            barInterval={barInterval}
            onTimeframeChange={handleTimeframeSelect}
            onResetToDaily={() => {
              setChartTimeframe("6m");
              setBarInterval("1d");
            }}
            onChartDataLoaded={setChartData}
            fairValue={analysis?.valuation_summary?.fair_value}
            hardStop={analysis?.playbook?.hard_stop}
            bulkDeals={analysis?.bulk_deals}
            blockDeals={analysis?.block_deals}
            insiderDeals={analysis?.insider_deals}
            sastDeals={analysis?.sast_deals}
            nextEarningsDate={analysis?.valuation_summary?.next_earnings_date}
            daysToEarnings={analysis?.valuation_summary?.days_to_earnings}
            swingEnabled={swingEnabled}
            onToggleSwing={handleToggleSwing}
            swingData={swingData}
            hoveredTradeTs={hoveredTradeTs}
            focusTradeRequest={focusTradeRequest}
          />
          <p className="stock-chart-disclaimer">
            {barInterval !== "1d"
              ? `${activeBarMeta.label} bars (${activeTfMeta.label} window), latest 20/50/200 DMA levels, support & resistance`
              : "Daily candles, SMAs, swing-low support, swing-high resistance, deal markers & swing trades"}{" "}
            via Yahoo Finance &amp; NSE. Quote source: {quoteSource || "app feed"} · updated {updatedLabel}.
          </p>
        </section>

        <aside className="stock-modal-info" aria-label="Important stock information">
          <section className="stock-info-card swing-system-card" aria-label="Swing system trades and risk reward">
            <div className="swing-card-head">
              <h3>Swing System</h3>
              <span className="swing-card-meta">
                {swingEnabled && swingData ? `after ${swingData.cost_pct}% costs` : "Off"}
              </span>
            </div>
            {!swingEnabled ? (
              <button type="button" className="swing-enable-btn" onClick={handleToggleSwing}>
                ▶ Show swing trades &amp; risk:reward
              </button>
            ) : (
              <>
                <div className="swing-controls-row">
                  <select
                    aria-label="Swing strategy"
                    className="swing-select"
                    value={swingStrat}
                    onChange={(e) => setSwingStrat(e.target.value)}
                  >
                    {(swingData?.strategies ?? ["VCP tightening break"]).map((s) => (
                      <option key={s} value={s}>
                        {s === "VCP tightening break" ? `★ ${s}` : s}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Swing exit rule"
                    className="swing-select"
                    value={swingExit}
                    onChange={(e) => setSwingExit(e.target.value)}
                  >
                    {Object.entries(swingData?.exits ?? { rr3_40: "3R or 40 days" }).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                {swingStatus === "loading" && !swingData ? (
                  <p className="research-empty-note">Computing 5-year daily swing setups…</p>
                ) : swingStatus === "error" ? (
                  <p className="research-empty-note">Swing system endpoint unavailable right now.</p>
                ) : swingData ? (
                  <>
                    {swingData.note ? (
                      <p className="research-empty-note">{swingData.note}</p>
                    ) : (
                      <>
                        {swingData.state && (
                          <div className={`swing-state-box is-${swingData.state.state.toLowerCase()}`}>
                            {swingData.state.state === "FORMING" ? (
                              <>
                                <strong>SETUP READY · waiting for trigger</strong>
                                <div className="swing-state-detail">
                                  Buy above <b>{formatPrice(swingData.state.trigger!)}</b> ({swingData.state.dist_pct}% away)
                                  {swingData.state.vol_need ? ` on ≥${swingData.state.vol_need.toLocaleString("en-IN")} vol` : " on ≥1.3× vol"}
                                </div>
                                <div className="swing-state-detail">
                                  Stop {formatPrice(swingData.state.stop!)} · Target {formatPrice(swingData.state.target!)}
                                  {swingData.state.risk_pct != null ? ` · Risk ${swingData.state.risk_pct}%` : ""}
                                </div>
                                <SwingRiskRewardBar
                                  entry={swingData.state.trigger!}
                                  stop={swingData.state.stop!}
                                  target={swingData.state.target}
                                />
                              </>
                            ) : swingData.state.state === "SIGNAL" ? (
                              <>
                                <strong>TRIGGERED at last close</strong>
                                <div className="swing-state-detail">
                                  ~{formatPrice(swingData.state.p_in!)} · SL {formatPrice(swingData.state.stop!)}
                                  {swingData.state.target ? ` · T ${formatPrice(swingData.state.target)}` : ""}
                                </div>
                                <SwingRiskRewardBar
                                  entry={swingData.state.p_in!}
                                  stop={swingData.state.stop!}
                                  target={swingData.state.target}
                                />
                              </>
                            ) : swingData.state.state === "OPEN" ? (
                              <>
                                <strong>OPEN SWING TRADE</strong>
                                <div className="swing-state-detail">
                                  Entry {formatPrice(swingData.state.p_in!)} · SL {formatPrice(swingData.state.stop!)}
                                  {swingData.state.target ? ` · T ${formatPrice(swingData.state.target)}` : ""}
                                </div>
                                <SwingRiskRewardBar
                                  entry={swingData.state.p_in!}
                                  stop={swingData.state.stop!}
                                  target={swingData.state.target}
                                />
                              </>
                            ) : (
                              <>
                                <strong>No setup right now</strong>
                                <div className="swing-checklist">
                                  <span className={swingData.state.trend ? "up" : "dn"}>
                                    {swingData.state.trend ? "✓" : "✗"} Uptrend (200/50/20)
                                  </span>
                                  <span className={swingData.state.near_high ? "up" : "dn"}>
                                    {swingData.state.near_high ? "✓" : "✗"} Near 52W high ({swingData.state.from_high ?? "—"}%)
                                  </span>
                                  <span className={swingData.state.tight ? "up" : "dn"}>
                                    {swingData.state.tight ? "✓" : "✗"} Tight 10-day base
                                  </span>
                                </div>
                              </>
                            )}
                            <div className="swing-meta-tags">
                              {swingData.state.rs63 != null && (
                                <span>RS63: <b className={swingData.state.rs63 >= 0 ? "up" : "dn"}>{formatSignedPct(swingData.state.rs63)}</b></span>
                              )}
                              {swingData.state.atr_pct != null && (
                                <span>ATR%: <b>{swingData.state.atr_pct}%</b></span>
                              )}
                              {swingData.candidate && <span className="swing-cand-badge">★ Core System</span>}
                            </div>
                            {swingData.state.mkt_up_known === false ? (
                              <div className="swing-mkt-pill unknown">
                                Market filter unknown (no Nifty data)
                              </div>
                            ) : (
                              <div className={`swing-mkt-pill ${swingData.state.mkt_up ? "up" : "dn"}`}>
                                {swingData.state.mkt_up
                                  ? "Market filter ON (Nifty > 200-DMA)"
                                  : "Market filter OFF (Nifty < 200-DMA): wait"}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="swing-stats-grid">
                          <div><span>Trades</span><strong>{swingData.summary.n}</strong></div>
                          <div><span>Win rate</span><strong>{swingData.summary.win != null ? `${swingData.summary.win}%` : "—"}</strong></div>
                          <div>
                            <span>Net</span>
                            <strong className={swingData.summary.totR >= 0 ? "up" : "dn"}>
                              {swingData.summary.totR > 0 ? "+" : ""}{swingData.summary.totR}R
                            </strong>
                          </div>
                          <div>
                            <span>Sum %</span>
                            <strong className={swingData.summary.pct >= 0 ? "up" : "dn"}>
                              {swingData.summary.pct > 0 ? "+" : ""}{swingData.summary.pct}%
                            </strong>
                          </div>
                          <div>
                            <span>Avg / trade</span>
                            <strong className={(swingData.summary.avgR ?? 0) >= 0 ? "up" : "dn"}>
                              {swingData.summary.avgR != null ? `${swingData.summary.avgR > 0 ? "+" : ""}${swingData.summary.avgR}R` : "—"}
                            </strong>
                          </div>
                          <div>
                            <span>Avg hold</span>
                            <strong>
                              {swingData.days_held.length
                                ? `${Math.round(swingData.days_held.reduce((a, b) => a + b, 0) / swingData.days_held.length)}d`
                                : "—"}
                            </strong>
                          </div>
                        </div>

                        <div className="swing-trades-list">
                          {swingData.trades.length > 0 ? (
                            [...swingData.trades].reverse().map((t, idx) => {
                              const isOpen = t.status !== "CLOSED";
                              const rNum = t.R ?? 0;
                              return (
                                <button
                                  key={`${t.t_in}-${idx}`}
                                  type="button"
                                  className={`swing-trade-row ${isOpen ? "is-live" : ""}`}
                                  onMouseEnter={() => setHoveredTradeTs(t.t_in)}
                                  onMouseLeave={() => setHoveredTradeTs(null)}
                                  onClick={() => handleFocusTrade(t)}
                                  title="Click to focus this trade on the daily chart"
                                >
                                  <span>
                                    {formatSwingDate(t.t_in)} <b className="up">LONG</b>
                                    {t.days != null ? <small className="swing-hold-tag"> · {t.days}d</small> : null}
                                  </span>
                                  <span>
                                    {isOpen ? (
                                      <>
                                        <b className="swing-live-tag">{t.status}</b> ₹{t.p_in} · SL ₹{t.stop}
                                      </>
                                    ) : (
                                      <>
                                        ₹{t.p_in}→₹{t.p_out}{" "}
                                        <b className={rNum >= 0 ? "up" : "dn"}>
                                          {rNum > 0 ? "+" : ""}{rNum}R{t.pct != null ? ` (${t.pct > 0 ? "+" : ""}${t.pct}%)` : ""}
                                        </b>
                                      </>
                                    )}
                                  </span>
                                </button>
                              );
                            })
                          ) : (
                            <div className="research-empty-note">No historical trades for this strategy.</div>
                          )}
                        </div>
                      </>
                    )}
                    <button type="button" className="swing-hide-btn" onClick={handleToggleSwing}>
                      Hide swing overlay
                    </button>
                  </>
                ) : null}
              </>
            )}
          </section>

          <section className="stock-info-card">
            <h3>Session &amp; volume</h3>
            <div className="stock-info-row"><span>{timeframeLabel === "today" ? "Previous close" : "Period start close"}</span><strong>{formatPrice(stock.prev_close)}</strong></div>
            <div className="stock-info-row"><span>{timeframeLabel === "today" ? "Day range" : "Period range"}</span><strong>{formatPrice(stock.day_low)} – {formatPrice(stock.day_high)}</strong></div>
            <div className="stock-range-track" aria-label={`Current price is ${Math.round(dayPosition)} percent through the ${timeframeLabel === "today" ? "day" : "period"} range`}>
              <i style={{ width: `${dayPosition}%` }} />
            </div>
            <div className="stock-info-row">
              <span>Volume / RVOL</span>
              <strong>
                {(stock.volume ?? 0).toLocaleString("en-IN")}
                {rvol != null ? ` · ${rvol.toFixed(2)}x` : ""}
              </strong>
            </div>
            <div className="stock-info-row">
              <span>20D Avg / Up-Dn Vol</span>
              <strong>
                {tech?.avg_vol_20 != null ? Math.round(tech.avg_vol_20).toLocaleString("en-IN") : "—"}
                {tech?.up_down_vol_20 != null ? ` · ${tech.up_down_vol_20.toFixed(2)}x` : ""}
              </strong>
            </div>
            <div className="stock-info-row"><span>Traded value</span><strong>{formatCr(stock.traded_value_cr, false)}</strong></div>
            <div className="stock-info-row">
              <span>Delivery % (Qty)</span>
              <strong>
                {levels?.delivery_pct != null ? `${levels.delivery_pct.toFixed(1)}%` : "—"}
                {levels?.delivery_qty != null ? ` (${levels.delivery_qty.toLocaleString("en-IN")})` : ""}
              </strong>
            </div>
          </section>

          <button
            type="button"
            className={`sidebar-more-btn ${showExtraTechnicalCards ? "is-open" : ""}`}
            aria-expanded={showExtraTechnicalCards}
            onClick={() => setShowExtraTechnicalCards((prev) => !prev)}
          >
            <span>{showExtraTechnicalCards ? "▼ Hide MAs, S/R & SMC, 52W & Pressure" : "▶ Show MAs, S/R & SMC, 52W & Pressure"}</span>
            <span className="sidebar-more-count">{showExtraTechnicalCards ? "Hide" : "+3 cards"}</span>
          </button>

          {showExtraTechnicalCards && (
            <>
              <section className="stock-info-card">
                <h3>MAs, S/R &amp; SMC</h3>
            {(
              [
                { label: "20-day MA", val: chartData?.moving_averages?.latest?.ma20, dotClass: "is-ma20" },
                { label: "50-day MA", val: chartData?.moving_averages?.latest?.ma50, dotClass: "is-ma50" },
                { label: "200-day MA", val: chartData?.moving_averages?.latest?.ma200, dotClass: "is-ma200" },
              ] as const
            ).map((ma) => {
              const diffPct = ma.val && ma.val > 0 ? ((stock.price - ma.val) / ma.val) * 100 : null;
              return (
                <div className="stock-info-row" key={ma.label}>
                  <span className="stock-ma-label">
                    <i className={`overlay-dot ${ma.dotClass}`} aria-hidden="true" />
                    {ma.label}
                  </span>
                  <strong>
                    {ma.val != null ? (
                      <>
                        {formatPrice(ma.val)}{" "}
                        {diffPct !== null && (
                          <span className={`stock-ma-diff ${diffPct >= 0 ? "up" : "dn"}`}>
                            ({formatPct(diffPct)})
                          </span>
                        )}
                      </>
                    ) : (
                      "—"
                    )}
                  </strong>
                </div>
              );
            })}
            <div className="stock-info-row">
              <span>Regime / Cross</span>
              <strong>
                {formatAlignment(maAlignment)} · {formatAlignment(crossState)}
                {tech?.sessions_since_cross != null ? ` (${tech.sessions_since_cross}d)` : ""}
                {slope200 != null ? ` · ${formatSignedPct(slope200)}` : ""}
              </strong>
            </div>
            <div className="stock-info-row">
              <span>ATR(14) / R:R</span>
              <strong>
                {atr14 != null ? `${formatPrice(atr14)} (${formatNum(atrPct, 2, "%")})` : "—"}
                {riskReward != null ? ` · ${riskReward.toFixed(1)}:1` : ""}
              </strong>
            </div>
            {chartData?.smc && (
              <div className="stock-support-list">
                <div className="stock-support-title">Smart Money &amp; Liquidity</div>
                <div className="stock-info-row">
                  <span>Structure</span>
                  <strong className={chartData.smc.last_structure?.dir === "bull" ? "up" : chartData.smc.last_structure?.dir === "bear" ? "dn" : ""}>
                    {chartData.smc.last_structure
                      ? `${chartData.smc.last_structure.type} ${chartData.smc.last_structure.dir.toUpperCase()} @ ${formatPrice(chartData.smc.last_structure.level)}`
                      : "No recent break"}
                  </strong>
                </div>
                <div className="stock-info-row">
                  <span>PDH / PDL</span>
                  <strong>
                    {chartData.smc.liquidity.pdh != null ? formatPrice(chartData.smc.liquidity.pdh) : "—"} /{" "}
                    {chartData.smc.liquidity.pdl != null ? formatPrice(chartData.smc.liquidity.pdl) : "—"}
                  </strong>
                </div>
                <div className="stock-info-row">
                  <span>Swept / Buyers</span>
                  <strong>
                    {chartData.smc.liquidity.swept.length ? chartData.smc.liquidity.swept.join(", ") : "None"}
                    {chartData.smc.buyers_pct != null ? ` · ${chartData.smc.buyers_pct}% buyers` : ""}
                  </strong>
                </div>
                <div className="stock-info-row">
                  <span>Open OB / FVG</span>
                  <strong>{chartData.smc.order_blocks.length} OB · {chartData.smc.fvgs.length} FVG</strong>
                </div>
              </div>
            )}
            <div className="stock-support-list">
              <div className="stock-support-title">Support &amp; resistance zones</div>
              {chartData?.support_zones?.length ? (
                chartData.support_zones.map((zone, idx) => (
                  <div className="stock-info-row" key={`${zone.label}-${idx}`}>
                    <span className="stock-support-badge">
                      {zone.label} · {zone.strength} {zone.strength === 1 ? "test" : "tests"}
                    </span>
                    <strong>{formatPrice(zone.low)} – {formatPrice(zone.high)}</strong>
                  </div>
                ))
              ) : (
                <div className="stock-info-row">
                  <span>{chartData ? "No clear support zone below price" : "Loading…"}</span>
                </div>
              )}
              {chartData?.resistance_zones?.map((zone, idx) => (
                <div className="stock-info-row" key={`${zone.label}-${idx}`}>
                  <span className="stock-resistance-badge">
                    {zone.label} · {zone.strength} {zone.strength === 1 ? "test" : "tests"}
                  </span>
                  <strong>{formatPrice(zone.low)} – {formatPrice(zone.high)}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="stock-info-card">
            <h3>52 week range</h3>
            <div className="stock-range-labels"><span>{formatPrice(stock.w52_low)}</span><span>{formatPrice(stock.w52_high)}</span></div>
            <div className="stock-range-track" aria-label={`Current price is ${Math.round(yearPosition)} percent through the 52 week range`}>
              <i style={{ width: `${yearPosition}%` }} />
            </div>
            <div className="stock-info-row">
              <span>Position / 52W DD</span>
              <strong>
                {Math.round(yearPosition)}% ·{" "}
                <span className={drawdown52w != null && drawdown52w < -20 ? "dn" : ""}>
                  {formatSignedPct(drawdown52w)}
                </span>
              </strong>
            </div>
          </section>

          <section className="stock-info-card stock-pressure-card">
            <div className="stock-pressure-head">
              <div><h3>Estimated pressure</h3><strong className={stock.est_flow_cr >= 0 ? "up" : "dn"}>{formatCr(stock.est_flow_cr)}</strong></div>
              <span className="stock-proxy-tag">{stock.direction} · {Math.round(stock.pressure_pct)}%</span>
            </div>
            <div className="stock-info-row" style={{ marginTop: 8 }}>
              <span>MFM / CMF(20) / RSI(14)</span>
              <strong>
                {formatNum(stock.mfm, 2)} / {formatNum(cmf20, 2)} / {formatNum(rsi14, 1)}
              </strong>
            </div>
            <p>Close-location estimate based on traded value; not exchange-reported net buying.</p>
          </section>
            </>
          )}
        </aside>
      </div>

      {/* Band 5: 5-Tab Sector-Aware Research Deck */}
      <section className="stock-research-deck" aria-label="Institutional parameter research deck">
        <div className="stock-research-head">
          <div
            className="research-tabs"
            role="tablist"
            aria-label="Research parameter pillars"
            onKeyDown={(event) => {
              const currentIdx = RESEARCH_TABS.findIndex((t) => t.key === activeTab);
              if (currentIdx < 0) return;
              let nextIdx = currentIdx;
              if (event.key === "ArrowRight") nextIdx = (currentIdx + 1) % RESEARCH_TABS.length;
              else if (event.key === "ArrowLeft") nextIdx = (currentIdx - 1 + RESEARCH_TABS.length) % RESEARCH_TABS.length;
              else if (event.key === "Home") nextIdx = 0;
              else if (event.key === "End") nextIdx = RESEARCH_TABS.length - 1;
              else return;
              event.preventDefault();
              const nextTab = RESEARCH_TABS[nextIdx];
              setActiveTab(nextTab.key);
              document.getElementById(`research-tab-${nextTab.key}`)?.focus();
            }}
          >
            {RESEARCH_TABS.map((tab) => {
              const isSelected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  id={`research-tab-${tab.key}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`research-panel-${tab.key}`}
                  tabIndex={isSelected ? 0 : -1}
                  className={`research-tab-btn ${isSelected ? "is-active" : ""}`}
                  onClick={() => setActiveTab(tab.key)}
                >
                  <span>{tab.label}</span>
                  {tab.key === "deals_disclosures" && dealCount > 0 && (
                    <span className="research-tab-badge is-deals">{dealCount}</span>
                  )}
                  {tab.key === "red_flags_catalysts" && (analysis?.red_flag_count ?? 0) > 0 && (
                    <span className="research-tab-badge">{analysis?.red_flag_count}</span>
                  )}
                </button>
              );
            })}
          </div>
          {analysis && (
            <div className="research-deck-meta">
              <span className="stock-sector-mode-tag">
                {analysis.sector_mode === "BANK_FINANCIALS" ? "BANK / FINANCIALS MODE" : "NON-FINANCIAL MODE"}
              </span>
              <span className="research-cov-text">
                Fundamental coverage: {Math.round(analysis.scores.fundamental_coverage_pct)}%
              </span>
            </div>
          )}
        </div>

        {analysis ? (
          <div
            key={activeTab}
            id={`research-panel-${activeTab}`}
            className="stock-research-body"
            role="tabpanel"
            aria-labelledby={`research-tab-${activeTab}`}
          >
            {activeTab === "valuation" && (
              <ValuationFootballField
                price={stock.price}
                bear={analysis.valuation_summary.bear_value}
                fair={analysis.valuation_summary.fair_value}
                bull={analysis.valuation_summary.bull_value}
                marginOfSafetyPct={analysis.valuation_summary.margin_of_safety_pct}
              />
            )}

            {activeTab === "deals_disclosures" ? (
              <div className="research-deals-box is-full">
                <div className="research-deals-head">
                  <div>
                    <h4>Bulk, Block, Insider (PIT) &amp; SAST Disclosures ({stock.symbol})</h4>
                    <p className="deals-subnote">
                      Merged from live NSE large-deal snapshots, 180-day local archive, and NSE PIT/SAST filings.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="deals-refresh-btn"
                    onClick={handleRefreshDeals}
                    disabled={refreshingDeals}
                  >
                    {refreshingDeals ? "Refreshing…" : "Refresh NSE"}
                  </button>
                </div>

                <div className="deals-kpi-strip">
                  <div>
                    <span>Total Deals</span>
                    <strong>{dealCount}</strong>
                  </div>
                  <div>
                    <span>Net Deal Value</span>
                    <strong className={(analysis.deals_summary?.net_value_cr ?? 0) >= 0 ? "up" : "dn"}>
                      {analysis.deals_summary
                        ? `₹${analysis.deals_summary.net_value_cr > 0 ? "+" : ""}${analysis.deals_summary.net_value_cr.toFixed(2)} Cr`
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <span>Promoter / Insider</span>
                    <strong
                      className={
                        analysis.deals_summary?.promoter_activity === "NET_ACCUMULATION"
                          ? "up"
                          : analysis.deals_summary?.promoter_activity === "NET_DISPOSAL"
                            ? "dn"
                            : ""
                      }
                    >
                      {formatAlignment(analysis.deals_summary?.promoter_activity || "NONE")}
                    </strong>
                  </div>
                  <div>
                    <span>Latest Deal Date</span>
                    <strong>{analysis.deals_summary?.latest_deal_date || "—"}</strong>
                  </div>
                </div>

                <DealsVisualSummary deals={filteredDeals} summary={analysis.deals_summary} />

                <div className="deals-filter-pills" role="group" aria-label="Filter deals by type">
                  {(
                    [
                      { key: "ALL", label: "All", count: dealCount },
                      { key: "BULK", label: "Bulk", count: bulkList.length },
                      { key: "BLOCK", label: "Block", count: blockList.length },
                      { key: "INSIDER", label: "Insider (PIT)", count: insiderList.length },
                      { key: "SAST", label: "SAST", count: sastList.length },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      className={`deals-filter-pill ${dealFilter === pill.key ? "is-active" : ""}`}
                      onClick={() => setDealFilter(pill.key)}
                    >
                      {pill.label} ({pill.count})
                    </button>
                  ))}
                </div>

                {filteredDeals.length > 0 ? (
                  <div className="inst-table-wrap">
                    <table className="inst-table">
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Date</th>
                          <th>Client / Acquirer</th>
                          <th>Role</th>
                          <th>Side</th>
                          <th>Qty</th>
                          <th>Price</th>
                          <th>Value</th>
                          <th>Holding</th>
                          <th>Filing</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredDeals.map((deal, idx) => {
                          const kind = String(deal.kind || "BULK").toUpperCase();
                          const side = dealVal(deal, ["side", "buySell", "buy_sell", "transactionType"]);
                          const sideUpper = side.toUpperCase();
                          const valCr = deal.value_cr;
                          const pctEq = deal.pct_equity;
                          const preEq = deal.pre_holding_pct;
                          const postEq = deal.post_holding_pct;
                          const holdingStr =
                            preEq != null && postEq != null
                              ? `${preEq.toFixed(2)}%→${postEq.toFixed(2)}%`
                              : pctEq != null
                                ? `${pctEq.toFixed(2)}%`
                                : "—";
                          return (
                            <tr key={`${kind}-${idx}`}>
                              <td>
                                <span
                                  className={`research-source-tag ${
                                    kind === "INSIDER" || kind === "SAST" ? "is-filing" : "is-live"
                                  }`}
                                >
                                  {kind}
                                </span>
                              </td>
                              <td>{dealVal(deal, ["date", "tradeDate", "trade_date"])}</td>
                              <td className="deals-client-cell">{dealVal(deal, ["client", "clientName", "client_name"])}</td>
                              <td>{dealVal(deal, ["role", "personCategory", "category"])}</td>
                              <td className={sideUpper.includes("BUY") ? "up" : sideUpper.includes("SELL") ? "dn" : ""}>
                                {side}
                                {deal.is_transfer === true && (
                                  <span
                                    className="research-source-tag is-filing"
                                    style={{ marginLeft: 6 }}
                                    title={String(
                                      deal.transfer_note ??
                                        "Matched buy/sell pair (same qty & price, same day) — likely an inter-fund transfer, not net buying/selling."
                                    )}
                                  >
                                    Transfer
                                  </span>
                                )}
                              </td>
                              <td>{formatDealQty(deal.quantity ?? deal.qty)}</td>
                              <td>{formatDealPrice(deal.price ?? deal.tradePrice ?? deal.trade_price)}</td>
                              <td>{typeof valCr === "number" ? `₹${valCr.toFixed(2)} Cr` : "—"}</td>
                              <td>{holdingStr}</td>
                              <td>
                                {deal.filing_url ? (
                                  <a href={String(deal.filing_url)} target="_blank" rel="noopener noreferrer" className="deals-filing-link">
                                    ↗
                                  </a>
                                ) : (
                                  "—"
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="research-empty-note">
                    No {dealFilter === "ALL" ? "bulk, block, insider, or SAST" : dealFilter.toLowerCase()} deals recorded for {stock.symbol}. Live &amp; historical NSE filings populate automatically when NSE responds (or via <code>NSE_PROXY_URL</code>).
                  </p>
                )}
              </div>
            ) : (
              <>
                {activeTab === "growth_quality" && (
                  <FinancialTrendChart
                    quarterly={analysis.quarterly_results}
                    annual={analysis.annual_financials}
                  />
                )}

                {activeTab === "balance_sheet" && (
                  <ShareholdingVisual history={analysis.shareholding_history} />
                )}

                <div className="research-metrics-grid">
                  {tabRows.map((row) => (
                    <MetricCard key={row.key} row={row} />
                  ))}
                </div>

                {activeTab === "flow_technicals" && (
                  <>
                    <SectorPeersChart
                      symbol={stock.symbol}
                      peers={analysis.peers}
                      onSelectSymbol={onSelectSymbol}
                    />
                    <div className="research-deals-box">
                      <div className="research-deals-head">
                        <h4>Recent Deals &amp; Disclosures ({stock.symbol})</h4>
                        <button
                          type="button"
                          className="deals-link-btn"
                          onClick={() => setActiveTab("deals_disclosures")}
                        >
                          Open Deals &amp; Disclosures ({dealCount}) →
                        </button>
                      </div>
                      {dealCount > 0 ? (
                        <div className="inst-table-wrap">
                          <table className="inst-table">
                            <thead>
                              <tr><th>Type</th><th>Date</th><th>Client</th><th>Side</th><th>Qty</th><th>Price</th><th>Value</th></tr>
                            </thead>
                            <tbody>
                              {unifiedDeals.slice(0, 6).map((deal, idx) => {
                                const kind = String(deal.kind || "BULK").toUpperCase();
                                const side = dealVal(deal, ["side", "buySell", "buy_sell", "transactionType"]);
                                const sideUpper = side.toUpperCase();
                                return (
                                  <tr key={`flow-deal-${idx}`}>
                                    <td><span className="research-source-tag is-live">{kind}</span></td>
                                    <td>{dealVal(deal, ["date", "tradeDate", "trade_date"])}</td>
                                    <td className="deals-client-cell">{dealVal(deal, ["client", "clientName", "client_name"])}</td>
                                    <td className={sideUpper.includes("BUY") ? "up" : sideUpper.includes("SELL") ? "dn" : ""}>{side}</td>
                                    <td>{formatDealQty(deal.quantity ?? deal.qty)}</td>
                                    <td>{formatDealPrice(deal.price ?? deal.tradePrice ?? deal.trade_price)}</td>
                                    <td>{typeof deal.value_cr === "number" ? `₹${deal.value_cr.toFixed(2)} Cr` : "—"}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="research-empty-note">No recent exchange bulk, block, insider, or SAST deals reported for {stock.symbol}.</p>
                      )}
                    </div>
                  </>
                )}

                {activeTab === "red_flags_catalysts" && (
                  <div className="visual-catalysts-stack">
                    {Boolean(analysis.corporate_announcements?.length) && (
                      <section className="visual-card" aria-label="Recent NSE corporate announcements">
                        <div className="visual-card-head">
                          <div>
                            <h4>Corporate Announcements ({stock.symbol})</h4>
                            <p className="visual-card-sub">Recent NSE filings across results, dividends, orders &amp; governance</p>
                          </div>
                        </div>
                        <div className="visual-ann-list">
                          {(analysis.corporate_announcements ?? []).map((ann, idx) => (
                            <div key={`${ann.date}-${idx}`} className="visual-ann-row">
                              <div className="visual-ann-meta">
                                <span className="research-source-tag is-filing">{ann.category}</span>
                                <small>{ann.date}</small>
                              </div>
                              <div className="visual-ann-body">
                                <strong>{ann.subject}</strong>
                                {ann.detail && <p>{ann.detail}</p>}
                              </div>
                              {ann.attachment && (
                                <a
                                  href={ann.attachment}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="deals-filing-link"
                                  title="Open NSE PDF filing"
                                >
                                  PDF ↗
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                    <SwotMatrix swot={analysis.swot} />
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="research-empty-note">
            {analysisStatus === "error"
              ? "Detailed pillar cards unavailable while advisor endpoint is offline."
              : "Loading valuation, profitability, balance sheet, flow & governance pillars…"}
          </div>
        )}
      </section>
    </dialog>
  );
}
