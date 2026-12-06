import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AdvisorMetricRow,
  AdvisorVerdict,
  StockAnalysisData,
  StockChartData,
  StockFlow,
} from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";
import StockPriceChart, { type ChartBarInterval, type ChartTimeframe } from "./StockPriceChart";

interface StockDrawerProps {
  stock: StockFlow | null;
  quoteSource?: string;
  quoteUpdatedAt?: string;
  timeframeLabel?: string;
  onClose: () => void;
}

type ResearchTabKey =
  | "valuation"
  | "growth_quality"
  | "balance_sheet"
  | "flow_technicals"
  | "red_flags_catalysts";

const API_BASE = (import.meta.env.VITE_API_BASE || "http://localhost:8000").replace(/\/+$/, "");

const CHART_TIMEFRAMES: ReadonlyArray<{ key: ChartTimeframe; label: string; windowLabel: string }> = [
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

export default function StockDrawer({ stock, quoteSource, quoteUpdatedAt, timeframeLabel = "today", onClose }: StockDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>("1w");
  const [barInterval, setBarInterval] = useState<ChartBarInterval>("15m");
  const [chartData, setChartData] = useState<StockChartData | null>(null);
  const [analysis, setAnalysis] = useState<StockAnalysisData | null>(null);
  const [analysisStatus, setAnalysisStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisAttempt, setAnalysisAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<ResearchTabKey>("valuation");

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
    setChartTimeframe("1w");
    setBarInterval("15m");
  }, [stock?.symbol]);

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

  const tabRows = analysis?.tabs?.[activeTab] ?? [];
  const dealCount = (analysis?.bulk_deals?.length ?? 0) + (analysis?.block_deals?.length ?? 0);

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
            nextEarningsDate={analysis?.valuation_summary?.next_earnings_date}
            daysToEarnings={analysis?.valuation_summary?.days_to_earnings}
          />
          <p className="stock-chart-disclaimer">
            {barInterval !== "1d"
              ? `${activeBarMeta.label} bars (${activeTfMeta.label} window), latest 20/50/200 DMA levels, support & resistance`
              : "Daily candles, SMAs, swing-low support, swing-high resistance & deal markers"}{" "}
            via Yahoo Finance &amp; NSE. Quote source: {quoteSource || "app feed"} · updated {updatedLabel}.
          </p>
        </section>

        <aside className="stock-modal-info" aria-label="Important stock information">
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
            <div className="stock-info-row"><span>Traded value</span><strong>{formatCr(stock.traded_value_cr, false)}</strong></div>
            <div className="stock-info-row">
              <span>Delivery % (Today / 20D)</span>
              <strong>
                {levels?.delivery_pct != null ? `${levels.delivery_pct.toFixed(1)}%` : "—"}
                {levels?.delivery_20d_pct != null ? ` vs ${levels.delivery_20d_pct.toFixed(1)}%` : ""}
              </strong>
            </div>
          </section>

          <section className="stock-info-card">
            <h3>MAs, S/R &amp; volatility</h3>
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
                {slope200 != null ? ` (${formatSignedPct(slope200)})` : ""}
              </strong>
            </div>
            <div className="stock-info-row">
              <span>ATR(14) / R:R</span>
              <strong>
                {atr14 != null ? `${formatPrice(atr14)} (${formatNum(atrPct, 2, "%")})` : "—"}
                {riskReward != null ? ` · ${riskReward.toFixed(1)}:1` : ""}
              </strong>
            </div>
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
              <span className="stock-proxy-tag">Proxy</span>
            </div>
            <div className="stock-info-row" style={{ marginTop: 8 }}>
              <span>MFM / CMF(20) / RSI(14)</span>
              <strong>
                {formatNum(stock.mfm, 2)} / {formatNum(cmf20, 2)} / {formatNum(rsi14, 1)}
              </strong>
            </div>
            <p>Close-location estimate based on traded value; not exchange-reported net buying.</p>
          </section>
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

            <div className="research-metrics-grid">
              {tabRows.map((row) => (
                <MetricCard key={row.key} row={row} />
              ))}
            </div>

            {activeTab === "flow_technicals" && (
              <div className="research-deals-box">
                <div className="research-deals-head">
                  <h4>Recent NSE Bulk &amp; Block Deals ({stock.symbol})</h4>
                  <span>{dealCount} {dealCount === 1 ? "deal" : "deals"}</span>
                </div>
                {dealCount > 0 ? (
                  <div className="inst-table-wrap">
                    <table className="inst-table">
                      <thead>
                        <tr><th>Type</th><th>Date</th><th>Client</th><th>Side</th><th>Qty</th><th>Price</th></tr>
                      </thead>
                      <tbody>
                        {(analysis.block_deals ?? []).map((deal, idx) => {
                          const side = dealVal(deal, ["buySell", "buy_sell", "transactionType", "side"]);
                          const sideUpper = side.toUpperCase();
                          return (
                            <tr key={`blk-${idx}`}>
                              <td><span className="research-source-tag is-live">BLOCK</span></td>
                              <td>{dealVal(deal, ["date", "tradeDate", "trade_date"])}</td>
                              <td>{dealVal(deal, ["clientName", "client_name", "client"])}</td>
                              <td className={sideUpper.includes("BUY") ? "up" : sideUpper.includes("SELL") ? "dn" : ""}>{side}</td>
                              <td>{dealVal(deal, ["quantity", "qty"])}</td>
                              <td>{dealVal(deal, ["price", "tradePrice", "trade_price"])}</td>
                            </tr>
                          );
                        })}
                        {(analysis.bulk_deals ?? []).map((deal, idx) => {
                          const side = dealVal(deal, ["buySell", "buy_sell", "transactionType", "side"]);
                          const sideUpper = side.toUpperCase();
                          return (
                            <tr key={`bulk-${idx}`}>
                              <td><span className="research-source-tag is-live">BULK</span></td>
                              <td>{dealVal(deal, ["date", "tradeDate", "trade_date"])}</td>
                              <td>{dealVal(deal, ["clientName", "client_name", "client"])}</td>
                              <td className={sideUpper.includes("BUY") ? "up" : sideUpper.includes("SELL") ? "dn" : ""}>{side}</td>
                              <td>{dealVal(deal, ["quantity", "qty"])}</td>
                              <td>{dealVal(deal, ["price", "tradePrice", "trade_price"])}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="research-empty-note">No recent exchange bulk or block deals reported for {stock.symbol}.</p>
                )}
              </div>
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
