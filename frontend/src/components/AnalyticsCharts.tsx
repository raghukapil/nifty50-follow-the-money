import React, { useMemo, useRef, useState } from "react";
import { FiiDiiDailyRecord, SectorFlow, StockFlow } from "../types";
import { formatCr, formatPct } from "../utils/format";

export interface FiiDiiFlowChartProps {
  history: FiiDiiDailyRecord[];
}

export interface SectorAnalyticsChartProps {
  sectors: SectorFlow[];
  stocks: StockFlow[];
  focusSector: string | null;
  onToggleSector: (sector: string) => void;
}

interface Point2D {
  x: number;
  y: number;
}

const FII_COLOR = "#38bdf8";
const DII_COLOR = "var(--hi)";

function formatShortDate(raw: string): string {
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
    });
  }
  return raw;
}

function formatAxisCr(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : val > 0 ? "+" : "";
  if (abs >= 100000) return `${sign}₹${(abs / 1000).toFixed(0)}k`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(1)}k`;
  if (abs === 0) return "₹0";
  return `${sign}₹${abs.toFixed(0)}`;
}

function fmtPlainCr(val: number): string {
  return `₹${Number(val || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} Cr`;
}

/**
 * Generates a smooth monotone cubic SVG path (Fritsch-Carlson) so cumulative
 * curves never overshoot between unevenly spaced points.
 */
function buildMonotonePath(points: Point2D[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const n = points.length;
  const slopes: number[] = [];
  const dxs: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1].x - points[i].x || 1;
    const dy = points[i + 1].y - points[i].y;
    dxs.push(dx);
    slopes.push(dy / dx);
  }

  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const m0 = slopes[i - 1];
    const m1 = slopes[i];
    if (m0 * m1 <= 0) {
      tangents[i] = 0;
    } else {
      const dx0 = dxs[i - 1];
      const dx1 = dxs[i];
      const common = dx0 + dx1;
      tangents[i] = (3 * common) / ((common + dx1) / m0 + (common + dx0) / m1);
    }
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const h = dxs[i] / 3;
    const c1x = p0.x + h;
    const c1y = p0.y + tangents[i] * h;
    const c2x = p1.x - h;
    const c2y = p1.y - tangents[i + 1] * h;
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return d;
}

function buildAreaPath(points: Point2D[], baselineY: number): string {
  if (points.length < 2) return "";
  const line = buildMonotonePath(points);
  const first = points[0];
  const last = points[points.length - 1];
  return `${line} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${first.x.toFixed(2)} ${baselineY.toFixed(2)} Z`;
}

export function FiiDiiFlowChart({ history }: FiiDiiFlowChartProps) {
  const [mode, setMode] = useState<"daily" | "cumulative">("daily");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ xPct: number; yPct: number }>({
    xPct: 50,
    yPct: 20,
  });
  const svgRef = useRef<SVGSVGElement | null>(null);

  const sorted = useMemo(() => {
    return [...history].sort((a, b) => {
      const ta = Date.parse(a.date);
      const tb = Date.parse(b.date);
      if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
      return a.date.localeCompare(b.date);
    });
  }, [history]);

  const cumulative = useMemo(() => {
    let fii = 0;
    let dii = 0;
    let total = 0;
    return sorted.map((row) => {
      fii += row.fii_net;
      dii += row.dii_net;
      total += row.total_net;
      return {
        ...row,
        cumFii: fii,
        cumDii: dii,
        cumTotal: total,
      };
    });
  }, [sorted]);

  const latestCum = cumulative[cumulative.length - 1] ?? null;

  const W = 620;
  const H = 274;
  const M = { top: 28, right: 18, bottom: 34, left: 62 };
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;

  const { yMin, yMax, ticks } = useMemo(() => {
    if (cumulative.length === 0) {
      return { yMin: -1000, yMax: 1000, ticks: [-1000, -500, 0, 500, 1000] };
    }
    const vals: number[] = [0];
    if (mode === "daily") {
      cumulative.forEach((d) => {
        vals.push(d.fii_net, d.dii_net, d.total_net);
      });
    } else {
      cumulative.forEach((d) => {
        vals.push(d.cumFii, d.cumDii, d.cumTotal);
      });
    }
    let minV = Math.min(...vals);
    let maxV = Math.max(...vals);
    if (minV === maxV) {
      minV -= 500;
      maxV += 500;
    } else {
      const pad = (maxV - minV) * 0.14;
      if (minV < 0) minV -= pad;
      if (maxV > 0) maxV += pad;
    }

    const tickCount = 4;
    const step = (maxV - minV) / tickCount;
    const tks: number[] = [];
    for (let i = 0; i <= tickCount; i++) {
      tks.push(minV + step * i);
    }
    if (!tks.some((t) => Math.abs(t) < (maxV - minV) * 0.05)) {
      tks.push(0);
    }
    tks.sort((a, b) => a - b);
    return { yMin: minV, yMax: maxV, ticks: tks };
  }, [cumulative, mode]);

  const yScale = (v: number) => {
    const ratio = (v - yMin) / (yMax - yMin || 1);
    return M.top + plotH - ratio * plotH;
  };

  const xCenter = (idx: number) => {
    const n = cumulative.length;
    if (n <= 1) return M.left + plotW / 2;
    if (mode === "daily") {
      const slot = plotW / n;
      return M.left + slot * idx + slot / 2;
    }
    return M.left + (idx / (n - 1)) * plotW;
  };

  const yZero = yScale(0);
  const slotW = cumulative.length > 0 ? plotW / cumulative.length : plotW;
  const barW = Math.max(4, Math.min(20, slotW * 0.34));

  const cumPaths = useMemo(() => {
    if (mode !== "cumulative" || cumulative.length === 0) return null;
    const fiiPts = cumulative.map((d, i) => ({ x: xCenter(i), y: yScale(d.cumFii) }));
    const diiPts = cumulative.map((d, i) => ({ x: xCenter(i), y: yScale(d.cumDii) }));
    const totPts = cumulative.map((d, i) => ({ x: xCenter(i), y: yScale(d.cumTotal) }));
    return {
      fiiPts,
      diiPts,
      totPts,
      fiiLine: buildMonotonePath(fiiPts),
      diiLine: buildMonotonePath(diiPts),
      totLine: buildMonotonePath(totPts),
      totArea: buildAreaPath(totPts, yZero),
      fiiArea: buildAreaPath(fiiPts, yZero),
    };
  }, [cumulative, mode, yMin, yMax]);

  const dailyNetLine = useMemo(() => {
    if (mode !== "daily" || cumulative.length < 2) return "";
    const pts = cumulative.map((d, i) => ({ x: xCenter(i), y: yScale(d.total_net) }));
    return buildMonotonePath(pts);
  }, [cumulative, mode, yMin, yMax]);

  const xTickIndices = useMemo(() => {
    const n = cumulative.length;
    if (n === 0) return [];
    const maxLabels = 6;
    if (n <= maxLabels) return cumulative.map((_, i) => i);
    const step = Math.ceil((n - 1) / (maxLabels - 1));
    const idxs: number[] = [];
    for (let i = 0; i < n; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== n - 1) idxs.push(n - 1);
    return idxs;
  }, [cumulative]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || cumulative.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const svgY = ((e.clientY - rect.top) / rect.height) * H;
    if (svgX < M.left - 14 || svgX > W - M.right + 14 || svgY < M.top - 10 || svgY > H - M.bottom + 14) {
      setHoverIdx(null);
      return;
    }

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < cumulative.length; i++) {
      const dist = Math.abs(xCenter(i) - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
    setTooltipPos({
      xPct: (xCenter(bestIdx) / W) * 100,
      yPct: Math.max(8, Math.min(72, (svgY / H) * 100)),
    });
  };

  const hoveredRow = hoverIdx !== null ? cumulative[hoverIdx] ?? null : null;

  return (
    <section className="card glass-panel card-pad analytics-card col-6">
      <div className="card-head">
        <div className="card-title-group">
          <h2>FII &amp; DII Flow Trends</h2>
          <p>
            {latestCum
              ? `${sorted.length} ${sorted.length === 1 ? "session" : "sessions"} · Cumulative Net ${formatCr(latestCum.cumTotal)}`
              : "Institutional cash flow dynamics"}
          </p>
        </div>

        <div className="seg" role="group" aria-label="FII and DII chart mode">
          <button
            type="button"
            className={mode === "daily" ? "active" : undefined}
            aria-pressed={mode === "daily"}
            onClick={() => setMode("daily")}
          >
            Daily Net
          </button>
          <button
            type="button"
            className={mode === "cumulative" ? "active" : undefined}
            aria-pressed={mode === "cumulative"}
            onClick={() => setMode("cumulative")}
          >
            Cumulative
          </button>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="empty-state" style={{ padding: "36px 16px" }}>
          No FII/DII daily records yet. Log a day or refresh from NSE to view daily and cumulative flow trends.
        </div>
      ) : (
        <>
          <div className="chart-box">
            <div className="chart-svg-wrap" style={{ position: "relative", width: "100%" }}>
              <svg
                ref={svgRef}
                viewBox={`0 0 ${W} ${H}`}
                style={{ width: "100%", height: "auto", display: "block", overflow: "visible", touchAction: "pan-y" }}
                role="img"
                aria-label={`FII and DII ${mode === "daily" ? "daily net" : "cumulative"} flow chart`}
                onPointerMove={handlePointerMove}
                onPointerLeave={() => setHoverIdx(null)}
              >
                <defs>
                  <linearGradient id="cumTotGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--in)" stopOpacity="0.34" />
                    <stop offset="100%" stopColor="var(--in)" stopOpacity="0.01" />
                  </linearGradient>
                  <linearGradient id="cumFiiGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={FII_COLOR} stopOpacity="0.24" />
                    <stop offset="100%" stopColor={FII_COLOR} stopOpacity="0.01" />
                  </linearGradient>
                  <filter id="glowLineFii" x="-12%" y="-12%" width="124%" height="124%">
                    <feGaussianBlur stdDeviation="2.4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

              {/* Y-axis gridlines & ₹ Cr labels */}
              {ticks.map((tk, idx) => {
                const y = yScale(tk);
                const isZero = Math.abs(tk) < 1e-6;
                return (
                  <g key={`yt-${idx}`}>
                    <line
                      x1={M.left}
                      y1={y}
                      x2={W - M.right}
                      y2={y}
                      stroke={isZero ? "var(--mute)" : "var(--line)"}
                      strokeWidth={isZero ? 1.25 : 1}
                      strokeOpacity={isZero ? 0.65 : 0.4}
                      strokeDasharray={isZero ? undefined : "3 4"}
                    />
                    <text
                      x={M.left - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fill={isZero ? "var(--ink)" : "var(--mute)"}
                      fontSize="10.5"
                      fontFamily='"JetBrains Mono", monospace'
                    >
                      {formatAxisCr(tk)}
                    </text>
                  </g>
                );
              })}

              {/* Unit label */}
              <text
                x={M.left - 8}
                y={11}
                textAnchor="end"
                fill="var(--mute)"
                fontSize="9.5"
                fontWeight={600}
              >
                ₹ Cr
              </text>

              {/* Hover column highlight */}
              {hoverIdx !== null && (
                <rect
                  x={
                    mode === "daily"
                      ? M.left + hoverIdx * slotW
                      : xCenter(hoverIdx) - Math.max(10, slotW * 0.4)
                  }
                  y={M.top}
                  width={mode === "daily" ? slotW : Math.max(20, slotW * 0.8)}
                  height={plotH}
                  rx={6}
                  fill="var(--ink)"
                  fillOpacity={0.055}
                  pointerEvents="none"
                />
              )}

              {mode === "daily" ? (
                <g>
                  {cumulative.map((d, i) => {
                    const cx = xCenter(i);
                    const fiiY = yScale(d.fii_net);
                    const diiY = yScale(d.dii_net);
                    const fiiH = Math.max(2, Math.abs(fiiY - yZero));
                    const diiH = Math.max(2, Math.abs(diiY - yZero));
                    const isHovered = hoverIdx === i;
                    const dimmed = hoverIdx !== null && !isHovered;
                    const opacity = dimmed ? 0.42 : isHovered ? 1 : 0.88;

                    return (
                      <g key={d.date} style={{ transition: "opacity 0.15s ease" }} opacity={opacity}>
                        <rect
                          x={cx - barW - 1.5}
                          y={d.fii_net >= 0 ? fiiY : yZero}
                          width={barW}
                          height={fiiH}
                          rx={3}
                          fill={FII_COLOR}
                          stroke={isHovered ? "var(--ink)" : "none"}
                          strokeOpacity={0.45}
                          strokeWidth={1}
                        />
                        <rect
                          x={cx + 1.5}
                          y={d.dii_net >= 0 ? diiY : yZero}
                          width={barW}
                          height={diiH}
                          rx={3}
                          fill={DII_COLOR}
                          stroke={isHovered ? "var(--ink)" : "none"}
                          strokeOpacity={0.45}
                          strokeWidth={1}
                        />
                      </g>
                    );
                  })}

                  {/* Combined net trend line & markers */}
                  {dailyNetLine && (
                    <path
                      d={dailyNetLine}
                      fill="none"
                      stroke="var(--ink)"
                      strokeOpacity={0.55}
                      strokeWidth={1.75}
                      strokeDasharray="4 3"
                      pointerEvents="none"
                    />
                  )}
                  {cumulative.map((d, i) => {
                    const cx = xCenter(i);
                    const cy = yScale(d.total_net);
                    const isHovered = hoverIdx === i;
                    return (
                      <circle
                        key={`net-${d.date}`}
                        cx={cx}
                        cy={cy}
                        r={isHovered ? 5.2 : 3.4}
                        fill={d.total_net >= 0 ? "var(--in)" : "var(--out)"}
                        stroke="var(--panel)"
                        strokeWidth={1.5}
                        style={{ transition: "r 0.15s ease" }}
                        pointerEvents="none"
                      />
                    );
                  })}
                </g>
              ) : (
                cumPaths && (
                  <g>
                    {cumPaths.fiiArea && (
                      <path d={cumPaths.fiiArea} fill="url(#cumFiiGrad)" pointerEvents="none" />
                    )}
                    {cumPaths.totArea && (
                      <path d={cumPaths.totArea} fill="url(#cumTotGrad)" pointerEvents="none" />
                    )}
                    <path
                      d={cumPaths.fiiLine}
                      fill="none"
                      stroke={FII_COLOR}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      filter="url(#glowLineFii)"
                      pointerEvents="none"
                    />
                    <path
                      d={cumPaths.diiLine}
                      fill="none"
                      stroke={DII_COLOR}
                      strokeWidth={2}
                      strokeLinecap="round"
                      pointerEvents="none"
                    />
                    <path
                      d={cumPaths.totLine}
                      fill="none"
                      stroke="var(--in)"
                      strokeWidth={2.8}
                      strokeLinecap="round"
                      filter="url(#glowLineFii)"
                      pointerEvents="none"
                    />

                    {/* Single point or hovered crosshair markers */}
                    {hoverIdx !== null ? (
                      <g pointerEvents="none">
                        <line
                          x1={xCenter(hoverIdx)}
                          y1={M.top}
                          x2={xCenter(hoverIdx)}
                          y2={H - M.bottom}
                          stroke="var(--ink)"
                          strokeOpacity={0.45}
                          strokeWidth={1}
                          strokeDasharray="3 3"
                        />
                        <circle
                          cx={cumPaths.fiiPts[hoverIdx].x}
                          cy={cumPaths.fiiPts[hoverIdx].y}
                          r={4.5}
                          fill={FII_COLOR}
                          stroke="var(--panel)"
                          strokeWidth={1.5}
                        />
                        <circle
                          cx={cumPaths.diiPts[hoverIdx].x}
                          cy={cumPaths.diiPts[hoverIdx].y}
                          r={4.5}
                          fill={DII_COLOR}
                          stroke="var(--panel)"
                          strokeWidth={1.5}
                        />
                        <circle
                          cx={cumPaths.totPts[hoverIdx].x}
                          cy={cumPaths.totPts[hoverIdx].y}
                          r={5.5}
                          fill="var(--in)"
                          stroke="var(--panel)"
                          strokeWidth={2}
                        />
                      </g>
                    ) : (
                      cumulative.length === 1 && (
                        <g pointerEvents="none">
                          <circle cx={cumPaths.fiiPts[0].x} cy={cumPaths.fiiPts[0].y} r={4.5} fill={FII_COLOR} />
                          <circle cx={cumPaths.diiPts[0].x} cy={cumPaths.diiPts[0].y} r={4.5} fill={DII_COLOR} />
                          <circle cx={cumPaths.totPts[0].x} cy={cumPaths.totPts[0].y} r={5.5} fill="var(--in)" />
                        </g>
                      )
                    )}
                  </g>
                )
              )}

              {/* X-axis date labels */}
              {xTickIndices.map((idx) => (
                <text
                  key={`xt-${idx}`}
                  x={xCenter(idx)}
                  y={H - 10}
                  textAnchor="middle"
                  fill={hoverIdx === idx ? "var(--ink)" : "var(--mute)"}
                  fontWeight={hoverIdx === idx ? 700 : 500}
                  fontSize="10.5"
                >
                  {formatShortDate(cumulative[idx].date)}
                </text>
              ))}
            </svg>

            {hoveredRow && (
              <div
                className="chart-tooltip glass-strong"
                style={{
                  position: "absolute",
                  pointerEvents: "none",
                  left: `${tooltipPos.xPct}%`,
                  top: `${Math.min(58, tooltipPos.yPct)}%`,
                  transform:
                    tooltipPos.xPct > 56
                      ? "translate(calc(-100% - 12px), -15%)"
                      : "translate(12px, -15%)",
                  zIndex: 10,
                  minWidth: 205,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6, color: "var(--ink)" }}>
                  {hoveredRow.date}
                </div>

                <div style={{ display: "grid", gap: 4, fontSize: 11.5 }}>
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                      <span style={{ color: FII_COLOR, fontWeight: 600 }}>FII Net</span>
                      <strong
                        className={
                          (mode === "cumulative" ? hoveredRow.cumFii : hoveredRow.fii_net) >= 0
                            ? "up"
                            : "dn"
                        }
                      >
                        {formatCr(mode === "cumulative" ? hoveredRow.cumFii : hoveredRow.fii_net)}
                      </strong>
                    </div>
                    <div style={{ color: "var(--mute)", fontSize: 10.5 }}>
                      Buy {fmtPlainCr(hoveredRow.fii_buy)} · Sell {fmtPlainCr(hoveredRow.fii_sell)}
                    </div>
                  </div>

                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                      <span style={{ color: DII_COLOR, fontWeight: 600 }}>DII Net</span>
                      <strong
                        className={
                          (mode === "cumulative" ? hoveredRow.cumDii : hoveredRow.dii_net) >= 0
                            ? "up"
                            : "dn"
                        }
                      >
                        {formatCr(mode === "cumulative" ? hoveredRow.cumDii : hoveredRow.dii_net)}
                      </strong>
                    </div>
                    <div style={{ color: "var(--mute)", fontSize: 10.5 }}>
                      Buy {fmtPlainCr(hoveredRow.dii_buy)} · Sell {fmtPlainCr(hoveredRow.dii_sell)}
                    </div>
                  </div>

                  <div
                    style={{
                      borderTop: "1px solid var(--line)",
                      paddingTop: 4,
                      marginTop: 2,
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <span style={{ color: "var(--ink)", fontWeight: 600 }}>
                      {mode === "cumulative" ? "Cumulative Net" : "Total Net"}
                    </span>
                    <strong
                      className={
                        (mode === "cumulative" ? hoveredRow.cumTotal : hoveredRow.total_net) >= 0
                          ? "up"
                          : "dn"
                      }
                    >
                      {formatCr(mode === "cumulative" ? hoveredRow.cumTotal : hoveredRow.total_net)}
                    </strong>
                  </div>
                </div>
              </div>
            )}
            </div>
          </div>
          <div className="chart-legend">
            <span className="legend-item">
              <span className="legend-dot" style={{ background: FII_COLOR }} />
              FII Net
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: DII_COLOR }} />
              DII Net
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--in)" }} />
              Combined Net
            </span>
          </div>
        </>
      )}
    </section>
  );
}

interface EnrichedSector {
  sector: SectorFlow;
  totalTurnover: number;
  topMover: StockFlow | null;
}

export function SectorAnalyticsChart({
  sectors,
  stocks,
  focusSector,
  onToggleSector,
}: SectorAnalyticsChartProps) {
  const [mode, setMode] = useState<"momentum" | "balance">("momentum");
  const [hoveredSector, setHoveredSector] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ xPct: number; yPct: number }>({
    xPct: 50,
    yPct: 30,
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const enrichedSectors = useMemo<EnrichedSector[]>(() => {
    const bySector = new Map<string, StockFlow[]>();
    stocks.forEach((st) => {
      const list = bySector.get(st.sector) ?? [];
      list.push(st);
      bySector.set(st.sector, list);
    });

    return sectors.map((sector) => {
      const list = bySector.get(sector.name) ?? [];
      const totalTurnover = list.reduce((acc, s) => acc + (s.traded_value_cr || 0), 0);
      let topMover: StockFlow | null = null;
      for (const st of list) {
        if (
          !topMover ||
          Math.abs(st.change_pct) > Math.abs(topMover.change_pct) ||
          (Math.abs(st.change_pct) === Math.abs(topMover.change_pct) &&
            Math.abs(st.est_flow_cr) > Math.abs(topMover.est_flow_cr))
        ) {
          topMover = st;
        }
      }
      return { sector, totalTurnover, topMover };
    });
  }, [sectors, stocks]);

  const sortedByFlow = useMemo(
    () => [...enrichedSectors].sort((a, b) => b.sector.net_flow_cr - a.sector.net_flow_cr),
    [enrichedSectors]
  );

  // Momentum Map geometry
  const W = 620;
  const H = 276;
  const M = { top: 26, right: 20, bottom: 36, left: 64 };
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;

  const momentumScale = useMemo(() => {
    if (enrichedSectors.length === 0) {
      return {
        xMin: -2,
        xMax: 2,
        yMin: -500,
        yMax: 500,
        maxMetric: 1,
      };
    }
    const xs = enrichedSectors.map((e) => e.sector.avg_change_pct);
    const ys = enrichedSectors.map((e) => e.sector.net_flow_cr);
    let xMin = Math.min(0, ...xs);
    let xMax = Math.max(0, ...xs);
    let yMin = Math.min(0, ...ys);
    let yMax = Math.max(0, ...ys);

    const xSpan = Math.max(0.8, xMax - xMin);
    xMin -= xSpan * 0.22;
    xMax += xSpan * 0.22;

    const ySpan = Math.max(100, yMax - yMin);
    yMin -= ySpan * 0.24;
    yMax += ySpan * 0.30;

    const maxMetric = Math.max(
      ...enrichedSectors.map((e) => (e.totalTurnover > 0 ? e.totalTurnover : e.sector.stock_count)),
      1
    );

    return { xMin, xMax, yMin, yMax, maxMetric };
  }, [enrichedSectors]);

  const xMap = (v: number) =>
    M.left + ((v - momentumScale.xMin) / (momentumScale.xMax - momentumScale.xMin || 1)) * plotW;
  const yMap = (v: number) =>
    M.top + plotH - ((v - momentumScale.yMin) / (momentumScale.yMax - momentumScale.yMin || 1)) * plotH;

  const xZero = xMap(0);
  const yZero = yMap(0);

  // Greedy collision-free label placement for Momentum Map bubbles
  const momentumBubbles = useMemo(() => {
    const items = enrichedSectors.map(({ sector, totalTurnover }) => {
      const cx = xMap(sector.avg_change_pct);
      const cy = yMap(sector.net_flow_cr);
      const metric = totalTurnover > 0 ? totalTurnover : sector.stock_count;
      const r = 9 + Math.sqrt(metric / momentumScale.maxMetric) * 16;
      const shortLabel =
        sector.name.length > 13 ? `${sector.name.slice(0, 12)}…` : sector.name;
      return { sector, cx, cy, r, shortLabel };
    });

    // Sort larger bubbles first so smaller nearby bubbles adapt around them
    const ordered = [...items].sort((a, b) => b.r - a.r);

    // Reserve corner quadrant label zones so sector labels don't collide with them
    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [
      { x1: M.left + 4, y1: M.top + 2, x2: M.left + 112, y2: M.top + 20 },
      { x1: W - M.right - 118, y1: M.top + 2, x2: W - M.right - 4, y2: M.top + 20 },
      { x1: M.left + 4, y1: H - M.bottom - 20, x2: M.left + 124, y2: H - M.bottom - 2 },
      { x1: W - M.right - 108, y1: H - M.bottom - 20, x2: W - M.right - 4, y2: H - M.bottom - 2 },
    ];

    const labelMap = new Map<
      string,
      { lx: number; ly: number; anchor: "start" | "middle" | "end" }
    >();

    for (const item of ordered) {
      const labelW = Math.max(40, item.shortLabel.length * 6.1 + 6);
      const labelH = 13;

      const candidates: Array<{
        lx: number;
        ly: number;
        anchor: "start" | "middle" | "end";
        box: { x1: number; y1: number; x2: number; y2: number };
      }> = [
        {
          lx: item.cx,
          ly: item.cy - item.r - 6,
          anchor: "middle",
          box: {
            x1: item.cx - labelW / 2,
            y1: item.cy - item.r - 6 - labelH,
            x2: item.cx + labelW / 2,
            y2: item.cy - item.r - 4,
          },
        },
        {
          lx: item.cx,
          ly: item.cy + item.r + 13,
          anchor: "middle",
          box: {
            x1: item.cx - labelW / 2,
            y1: item.cy + item.r + 2,
            x2: item.cx + labelW / 2,
            y2: item.cy + item.r + 15,
          },
        },
        {
          lx: item.cx + item.r + 6,
          ly: item.cy + 3.5,
          anchor: "start",
          box: {
            x1: item.cx + item.r + 5,
            y1: item.cy - 7,
            x2: item.cx + item.r + 6 + labelW,
            y2: item.cy + 6,
          },
        },
        {
          lx: item.cx - item.r - 6,
          ly: item.cy + 3.5,
          anchor: "end",
          box: {
            x1: item.cx - item.r - 6 - labelW,
            y1: item.cy - 7,
            x2: item.cx - item.r - 5,
            y2: item.cy + 6,
          },
        },
        {
          lx: item.cx + item.r * 0.75 + 4,
          ly: item.cy - item.r * 0.75 - 3,
          anchor: "start",
          box: {
            x1: item.cx + item.r * 0.75 + 4,
            y1: item.cy - item.r * 0.75 - 14,
            x2: item.cx + item.r * 0.75 + 4 + labelW,
            y2: item.cy - item.r * 0.75 - 1,
          },
        },
        {
          lx: item.cx - item.r * 0.75 - 4,
          ly: item.cy - item.r * 0.75 - 3,
          anchor: "end",
          box: {
            x1: item.cx - item.r * 0.75 - 4 - labelW,
            y1: item.cy - item.r * 0.75 - 14,
            x2: item.cx - item.r * 0.75 - 4,
            y2: item.cy - item.r * 0.75 - 1,
          },
        },
        {
          lx: item.cx + item.r * 0.75 + 4,
          ly: item.cy + item.r * 0.75 + 11,
          anchor: "start",
          box: {
            x1: item.cx + item.r * 0.75 + 4,
            y1: item.cy + item.r * 0.75,
            x2: item.cx + item.r * 0.75 + 4 + labelW,
            y2: item.cy + item.r * 0.75 + 13,
          },
        },
        {
          lx: item.cx - item.r * 0.75 - 4,
          ly: item.cy + item.r * 0.75 + 11,
          anchor: "end",
          box: {
            x1: item.cx - item.r * 0.75 - 4 - labelW,
            y1: item.cy + item.r * 0.75,
            x2: item.cx - item.r * 0.75 - 4,
            y2: item.cy + item.r * 0.75 + 13,
          },
        },
      ];

      let best = candidates[0];
      let bestPenalty = Infinity;

      for (const cand of candidates) {
        let penalty = 0;
        const { x1, y1, x2, y2 } = cand.box;

        // Out-of-plot penalty
        if (x1 < M.left + 2) penalty += (M.left + 2 - x1) * 40;
        if (x2 > W - M.right - 2) penalty += (x2 - (W - M.right - 2)) * 40;
        if (y1 < M.top + 2) penalty += (M.top + 2 - y1) * 40;
        if (y2 > H - M.bottom - 2) penalty += (y2 - (H - M.bottom - 2)) * 40;

        // Overlap with previously placed labels & corner tags
        for (const pb of placedBoxes) {
          const ox = Math.max(0, Math.min(x2, pb.x2) - Math.max(x1, pb.x1));
          const oy = Math.max(0, Math.min(y2, pb.y2) - Math.max(y1, pb.y1));
          if (ox > 0 && oy > 0) {
            penalty += ox * oy + 500;
          }
        }

        // Overlap with other sector bubbles
        for (const other of items) {
          if (other.sector.name === item.sector.name) continue;
          const nearX = Math.max(x1, Math.min(other.cx, x2));
          const nearY = Math.max(y1, Math.min(other.cy, y2));
          const dist = Math.hypot(other.cx - nearX, other.cy - nearY);
          if (dist < other.r + 3) {
            penalty += (other.r + 3 - dist) * 60 + 250;
          }
        }

        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          best = cand;
        }
      }

      placedBoxes.push(best.box);
      labelMap.set(item.sector.name, {
        lx: best.lx,
        ly: best.ly,
        anchor: best.anchor,
      });
    }

    return items.map((item) => ({
      ...item,
      labelPos: labelMap.get(item.sector.name)!,
    }));
  }, [enrichedSectors, momentumScale]);

  // Flow Balance geometry
  const balanceH = Math.max(268, sortedByFlow.length * 28 + 38);
  const bLeft = 128;
  const bRight = 76;
  const bTop = 18;
  const bPlotW = W - bLeft - bRight;

  const balanceDomain = useMemo(() => {
    if (sortedByFlow.length === 0) return { min: -500, max: 500 };
    const vals = sortedByFlow.map((e) => e.sector.net_flow_cr);
    let min = Math.min(0, ...vals);
    let max = Math.max(0, ...vals);
    if (min === max) {
      min -= 200;
      max += 200;
    } else {
      const pad = (max - min) * 0.08;
      if (min < 0) min -= pad;
      if (max > 0) max += pad;
    }
    return { min, max };
  }, [sortedByFlow]);

  const bxScale = (v: number) =>
    bLeft + ((v - balanceDomain.min) / (balanceDomain.max - balanceDomain.min || 1)) * bPlotW;
  const bxZero = bxScale(0);

  const updateTooltipFromEvent = (
    sectorName: string,
    clientX: number,
    clientY: number
  ) => {
    setHoveredSector(sectorName);
    if (!wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setTooltipPos({
      xPct: ((clientX - rect.left) / rect.width) * 100,
      yPct: ((clientY - rect.top) / rect.height) * 100,
    });
  };

  const hoveredEntry = useMemo(
    () => enrichedSectors.find((e) => e.sector.name === hoveredSector) ?? null,
    [enrichedSectors, hoveredSector]
  );

  return (
    <section className="card glass-panel card-pad analytics-card col-6">
      <div className="card-head">
        <div className="card-title-group">
          <h2>Sector Momentum &amp; Flow</h2>
          <p>
            {focusSector ? (
              <>
                Filtered: <strong style={{ color: "var(--hi)" }}>{focusSector}</strong>{" "}
                <button
                  type="button"
                  onClick={() => onToggleSector(focusSector)}
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    color: "var(--in)",
                    textDecoration: "underline",
                    fontSize: 12,
                  }}
                >
                  clear
                </button>
              </>
            ) : (
              `${sectors.length} sectors · Click any sector to filter`
            )}
          </p>
        </div>

        <div className="seg" role="group" aria-label="Sector analytics view">
          <button
            type="button"
            className={mode === "momentum" ? "active" : undefined}
            aria-pressed={mode === "momentum"}
            onClick={() => setMode("momentum")}
          >
            Momentum Map
          </button>
          <button
            type="button"
            className={mode === "balance" ? "active" : undefined}
            aria-pressed={mode === "balance"}
            onClick={() => setMode("balance")}
          >
            Flow Balance
          </button>
        </div>
      </div>

      {sectors.length === 0 ? (
        <div className="empty-state" style={{ padding: "36px 16px" }}>
          Waiting for sector flow data…
        </div>
      ) : (
        <>
          <div className="chart-box">
            <div
              ref={wrapRef}
              className="chart-svg-wrap"
              style={{ position: "relative", width: "100%" }}
              onPointerLeave={() => setHoveredSector(null)}
            >
          {mode === "momentum" ? (
            <svg
              viewBox={`0 0 ${W} ${H}`}
              style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }}
              role="img"
              aria-label="Sector momentum quadrant scatter chart comparing average change percent against net flow in crores"
            >
              {/* Outer plot frame */}
              <rect
                x={M.left}
                y={M.top}
                width={plotW}
                height={plotH}
                rx={10}
                fill="var(--bg2)"
                fillOpacity={0.35}
                stroke="var(--line)"
                strokeOpacity={0.45}
              />

              {/* Quadrant background tints */}
              <rect
                x={xZero}
                y={M.top}
                width={Math.max(0, W - M.right - xZero)}
                height={Math.max(0, yZero - M.top)}
                fill="var(--in)"
                fillOpacity={0.045}
                pointerEvents="none"
              />
              <rect
                x={M.left}
                y={yZero}
                width={Math.max(0, xZero - M.left)}
                height={Math.max(0, H - M.bottom - yZero)}
                fill="var(--out)"
                fillOpacity={0.045}
                pointerEvents="none"
              />

              {/* Quadrant crosshairs */}
              <line
                x1={M.left}
                y1={yZero}
                x2={W - M.right}
                y2={yZero}
                stroke="var(--mute)"
                strokeOpacity={0.55}
                strokeDasharray="4 4"
              />
              <line
                x1={xZero}
                y1={M.top}
                x2={xZero}
                y2={H - M.bottom}
                stroke="var(--mute)"
                strokeOpacity={0.55}
                strokeDasharray="4 4"
              />

              {/* Quadrant corner labels */}
              <text x={W - M.right - 10} y={M.top + 13} textAnchor="end" fontSize="9" fontWeight={600} letterSpacing="0.04em" fill="var(--in)" fillOpacity={0.58} pointerEvents="none">
                LEADING INFLOW
              </text>
              <text x={M.left + 10} y={M.top + 13} textAnchor="start" fontSize="9" fontWeight={600} letterSpacing="0.04em" fill="var(--mute)" fillOpacity={0.62} pointerEvents="none">
                ACCUMULATION
              </text>
              <text x={W - M.right - 10} y={H - M.bottom - 7} textAnchor="end" fontSize="9" fontWeight={600} letterSpacing="0.04em" fill="var(--mute)" fillOpacity={0.62} pointerEvents="none">
                DISTRIBUTION
              </text>
              <text x={M.left + 10} y={H - M.bottom - 7} textAnchor="start" fontSize="9" fontWeight={600} letterSpacing="0.04em" fill="var(--out)" fillOpacity={0.58} pointerEvents="none">
                LAGGING OUTFLOW
              </text>

              {/* Axis labels */}
              {[momentumScale.yMin, 0, momentumScale.yMax].map((yv, idx) => (
                <text
                  key={`my-${idx}`}
                  x={M.left - 8}
                  y={yMap(yv) + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill={yv === 0 ? "var(--ink)" : "var(--mute)"}
                  fontFamily='"JetBrains Mono", monospace'
                >
                  {formatAxisCr(yv)}
                </text>
              ))}
              <text
                x={M.left + plotW / 2}
                y={H - 8}
                textAnchor="middle"
                fontSize="10.5"
                fill="var(--mute)"
              >
                Avg Price Change (%) · Left: {momentumScale.xMin.toFixed(1)}% · Right: +{momentumScale.xMax.toFixed(1)}%
              </text>

              {/* Sector bubbles */}
              {momentumBubbles.map(({ sector, cx, cy, r, shortLabel, labelPos }) => {
                const isPos = sector.net_flow_cr >= 0;
                const isFocused = focusSector === sector.name;
                const isHovered = hoveredSector === sector.name;
                const dimmed =
                  (focusSector && !isFocused && !isHovered) ||
                  (hoveredSector !== null && !isHovered && !isFocused);

                const col = isPos ? "var(--in)" : "var(--out)";

                return (
                  <g
                    key={sector.name}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isFocused}
                    aria-label={`${sector.name}: net flow ${formatCr(sector.net_flow_cr)}, avg change ${formatPct(sector.avg_change_pct)}`}
                    style={{
                      cursor: "pointer",
                      outline: "none",
                      transition: "opacity 0.2s ease",
                    }}
                    opacity={dimmed ? 0.35 : 1}
                    onClick={() => onToggleSector(sector.name)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onToggleSector(sector.name);
                      }
                    }}
                    onPointerEnter={(e) => updateTooltipFromEvent(sector.name, e.clientX, e.clientY)}
                    onPointerMove={(e) => updateTooltipFromEvent(sector.name, e.clientX, e.clientY)}
                    onFocus={() => {
                      setHoveredSector(sector.name);
                      setTooltipPos({ xPct: (cx / W) * 100, yPct: (cy / H) * 100 });
                    }}
                    onBlur={() => setHoveredSector(null)}
                  >
                    <circle
                      cx={cx}
                      cy={cy}
                      r={r + (isHovered || isFocused ? 5 : 3)}
                      fill={isFocused ? "var(--hi)" : col}
                      fillOpacity={isHovered || isFocused ? 0.16 : 0.08}
                      stroke={isHovered || isFocused ? (isFocused ? "var(--hi)" : col) : "none"}
                      strokeOpacity={0.5}
                      strokeWidth={isHovered || isFocused ? 1.8 : 0}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={r}
                      fill={col}
                      fillOpacity={isHovered || isFocused ? 0.44 : 0.32}
                      stroke={isFocused ? "var(--hi)" : col}
                      strokeWidth={isFocused ? 2.5 : isHovered ? 2.2 : 1.6}
                      style={{
                        transformBox: "fill-box",
                        transformOrigin: "center",
                        transform: isHovered ? "scale(1.12)" : "scale(1)",
                        transition: "transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), fill-opacity 0.2s ease",
                      }}
                    />
                    <text
                      x={labelPos.lx}
                      y={labelPos.ly}
                      textAnchor={labelPos.anchor}
                      fontSize="10"
                      fontWeight={isFocused || isHovered ? 700 : 600}
                      fill="var(--ink)"
                      pointerEvents="none"
                    >
                      {shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          ) : (
            <svg
              viewBox={`0 0 ${W} ${balanceH}`}
              style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }}
              role="img"
              aria-label="Sector net inflow and outflow diverging bar chart"
            >
              {/* Zero vertical line */}
              <line
                x1={bxZero}
                y1={bTop - 4}
                x2={bxZero}
                y2={balanceH - 12}
                stroke="var(--mute)"
                strokeOpacity={0.6}
                strokeWidth={1.25}
              />

              {sortedByFlow.map(({ sector }, idx) => {
                const rowY = bTop + idx * 28;
                const isPos = sector.net_flow_cr >= 0;
                const xVal = bxScale(sector.net_flow_cr);
                const xStart = isPos ? bxZero : xVal;
                const wBar = Math.max(3, Math.abs(xVal - bxZero));
                const isFocused = focusSector === sector.name;
                const isHovered = hoveredSector === sector.name;
                const dimmed =
                  (focusSector && !isFocused && !isHovered) ||
                  (hoveredSector !== null && !isHovered && !isFocused);
                const col = isPos ? "var(--in)" : "var(--out)";

                return (
                  <g
                    key={sector.name}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isFocused}
                    aria-label={`${sector.name}: ${formatCr(sector.net_flow_cr)}`}
                    style={{ cursor: "pointer", outline: "none", transition: "opacity 0.18s ease" }}
                    opacity={dimmed ? 0.38 : 1}
                    onClick={() => onToggleSector(sector.name)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onToggleSector(sector.name);
                      }
                    }}
                    onPointerEnter={(e) => updateTooltipFromEvent(sector.name, e.clientX, e.clientY)}
                    onPointerMove={(e) => updateTooltipFromEvent(sector.name, e.clientX, e.clientY)}
                    onFocus={() => {
                      setHoveredSector(sector.name);
                      setTooltipPos({ xPct: 52, yPct: ((rowY + 10) / balanceH) * 100 });
                    }}
                    onBlur={() => setHoveredSector(null)}
                  >
                    {/* Hover / Focus row backdrop */}
                    <rect
                      x={4}
                      y={rowY - 2}
                      width={W - 8}
                      height={24}
                      rx={8}
                      fill={isFocused ? "var(--hi)" : "var(--ink)"}
                      fillOpacity={isFocused ? 0.1 : isHovered ? 0.06 : 0}
                      stroke={isFocused ? "var(--hi)" : "none"}
                      strokeOpacity={0.55}
                    />

                    {/* Sector name */}
                    <text
                      x={bLeft - 10}
                      y={rowY + 13}
                      textAnchor="end"
                      fontSize="11.5"
                      fontWeight={isFocused || isHovered ? 700 : 500}
                      fill={isFocused ? "var(--hi)" : "var(--ink)"}
                    >
                      {sector.name.length > 16 ? `${sector.name.slice(0, 15)}…` : sector.name}
                    </text>

                    {/* Track guide */}
                    <line
                      x1={bLeft}
                      y1={rowY + 10}
                      x2={W - bRight}
                      y2={rowY + 10}
                      stroke="var(--line)"
                      strokeOpacity={0.25}
                      strokeWidth={1}
                    />

                    {/* Diverging bar */}
                    <rect
                      x={xStart}
                      y={rowY + 3}
                      width={wBar}
                      height={14}
                      rx={5}
                      fill={col}
                      fillOpacity={isHovered || isFocused ? 0.92 : 0.76}
                      stroke={isFocused ? "var(--hi)" : "none"}
                      strokeWidth={1.2}
                      style={{
                        transition: "fill-opacity 0.15s ease",
                      }}
                    />

                    {/* Flow value label */}
                    <text
                      x={W - 8}
                      y={rowY + 13}
                      textAnchor="end"
                      fontSize="11"
                      fontWeight={600}
                      fontFamily='"JetBrains Mono", monospace'
                      fill={col}
                    >
                      {formatCr(sector.net_flow_cr)}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}

          {hoveredEntry && (
            <div
              className="chart-tooltip glass-strong"
              style={{
                position: "absolute",
                pointerEvents: "none",
                left: `${tooltipPos.xPct}%`,
                top: `${Math.max(10, Math.min(72, tooltipPos.yPct))}%`,
                transform:
                  tooltipPos.xPct > 55
                    ? "translate(calc(-100% - 12px), -25%)"
                    : "translate(12px, -25%)",
                zIndex: 10,
                minWidth: 196,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 6,
                }}
              >
                <strong style={{ fontSize: 12.5, color: "var(--ink)" }}>
                  {hoveredEntry.sector.name}
                </strong>
                {focusSector === hoveredEntry.sector.name && (
                  <span style={{ fontSize: 10, color: "var(--hi)", fontWeight: 700 }}>
                    FOCUSED
                  </span>
                )}
              </div>

              <div style={{ display: "grid", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <span style={{ color: "var(--mute)" }}>Net Flow</span>
                  <strong className={hoveredEntry.sector.net_flow_cr >= 0 ? "up" : "dn"}>
                    {formatCr(hoveredEntry.sector.net_flow_cr)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <span style={{ color: "var(--mute)" }}>Avg Change</span>
                  <strong className={hoveredEntry.sector.avg_change_pct >= 0 ? "up" : "dn"}>
                    {formatPct(hoveredEntry.sector.avg_change_pct)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <span style={{ color: "var(--mute)" }}>Constituents</span>
                  <strong style={{ color: "var(--ink)" }}>
                    {hoveredEntry.sector.stock_count} stocks
                  </strong>
                </div>
                {hoveredEntry.topMover && (
                  <div
                    style={{
                      borderTop: "1px solid var(--line)",
                      paddingTop: 4,
                      marginTop: 2,
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 10,
                      fontSize: 11,
                    }}
                  >
                    <span style={{ color: "var(--mute)" }}>Top Mover</span>
                    <span>
                      <strong style={{ color: "var(--ink)" }}>{hoveredEntry.topMover.symbol}</strong>{" "}
                      <span className={hoveredEntry.topMover.change_pct >= 0 ? "up" : "dn"}>
                        ({formatPct(hoveredEntry.topMover.change_pct)})
                      </span>
                    </span>
                  </div>
                )}
              </div>

              <div style={{ marginTop: 5, fontSize: 10, color: "var(--mute)" }}>
                {focusSector === hoveredEntry.sector.name
                  ? "Click to clear sector filter"
                  : "Click to filter by sector"}
              </div>
            </div>
          )}
            </div>
          </div>
          <div className="chart-legend">
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--in)" }} />
              Net Inflow
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--out)" }} />
              Net Outflow
            </span>
            <span className="legend-item">
              <span className="legend-dot" style={{ background: "var(--hi)" }} />
              Focused Sector
            </span>
          </div>
        </>
      )}
    </section>
  );
}
