import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IndexKey, IndexMeta, SectorFlow, StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface FlowFieldProps {
  selectedIndex: IndexKey;
  availableIndices: IndexMeta[];
  marketStatus: string;
  totalStocks: number;
  buyPressure: number;
  sellPressure: number;
  netFlowCr: number;
  sectors: SectorFlow[];
  stocks: StockFlow[];
  allStocks: StockFlow[];
  selectedSector: string;
  onSelectIndex: (index: IndexKey) => void;
  onSelectSector: (sector: string) => void;
  onSelectStock: (symbol: string) => void;
}

interface Particle {
  pathNode: SVGPathElement;
  len: number;
  dot: SVGCircleElement;
  t: number;
  speed: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const INFLOW_COLOR = "#2e795b";
const OUTFLOW_COLOR = "#b74832";

function bezierLink(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${mx.toFixed(1)} ${y1.toFixed(1)} ${mx.toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

export default function FlowField({
  selectedIndex,
  availableIndices,
  marketStatus,
  totalStocks,
  buyPressure,
  sellPressure,
  netFlowCr,
  sectors,
  stocks,
  allStocks,
  selectedSector,
  onSelectIndex,
  onSelectSector,
  onSelectStock,
}: FlowFieldProps) {
  const isMarketLive = marketStatus === "LIVE";
  const [weightMode, setWeightMode] = useState<"flow" | "value">("flow");
  const [isPaused, setIsPaused] = useState(!isMarketLive);
  const [hoveredTarget, setHoveredTarget] = useState<string | null>(null);

  useEffect(() => {
    setIsPaused(!isMarketLive);
  }, [isMarketLive]);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const hubRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const pausedRef = useRef(isPaused);
  const hoveredRef = useRef<string | null>(null);

  pausedRef.current = isPaused;
  hoveredRef.current = hoveredTarget;

  const isSectorMode = selectedSector !== "ALL";

  const sectorTurnoverMap = useMemo(() => {
    const map = new Map<string, number>();
    let totalTurnover = 0;
    allStocks.forEach((s) => {
      totalTurnover += s.traded_value_cr;
      map.set(s.sector, (map.get(s.sector) ?? 0) + s.traded_value_cr);
    });
    return { map, totalTurnover: Math.max(totalTurnover, 1) };
  }, [allStocks]);

  const activeSectorObj = useMemo(
    () => (isSectorMode ? sectors.find((s) => s.name === selectedSector) ?? null : null),
    [isSectorMode, sectors, selectedSector]
  );

  const rightSectors = useMemo(() => {
    const list = [...sectors];
    if (weightMode === "value") {
      list.sort(
        (a, b) =>
          (sectorTurnoverMap.map.get(b.name) ?? 0) -
          (sectorTurnoverMap.map.get(a.name) ?? 0)
      );
    }
    return list.slice(0, 6);
  }, [sectors, weightMode, sectorTurnoverMap]);

  const rightStocks = useMemo(() => stocks.slice(0, 8), [stocks]);

  const applyHighlight = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const h = hoveredRef.current;

    svg.querySelectorAll<SVGPathElement>("path[data-target-id]").forEach((path) => {
      const targetId = path.getAttribute("data-target-id");
      const baseW = Number(path.getAttribute("data-base-w") || "2");
      if (!h) {
        path.setAttribute("stroke-opacity", "0.52");
        path.setAttribute("stroke-width", baseW.toFixed(2));
      } else if (targetId === h) {
        path.setAttribute("stroke-opacity", "0.95");
        path.setAttribute("stroke-width", (baseW + 1.2).toFixed(2));
      } else {
        path.setAttribute("stroke-opacity", "0.10");
        path.setAttribute("stroke-width", baseW.toFixed(2));
      }
    });

    svg.querySelectorAll<SVGCircleElement>("circle[data-target-id]").forEach((dot) => {
      const targetId = dot.getAttribute("data-target-id");
      dot.style.opacity = !h ? "0.95" : targetId === h ? "1" : "0.10";
    });
  };

  useEffect(() => {
    applyHighlight();
  }, [hoveredTarget, selectedSector]);

  const rebuildLinks = () => {
    const body = bodyRef.current;
    const hub = hubRef.current;
    const svg = svgRef.current;
    if (!body || !hub || !svg) return;

    const rect = body.getBoundingClientRect();
    if (rect.width < 580 || rect.height === 0) {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      particlesRef.current = [];
      return;
    }

    svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const hubRect = hub.getBoundingClientRect();
    const x1 = hubRect.right - rect.left + 2;
    const y1 = hubRect.top + hubRect.height / 2 - rect.top;

    const edgeGroup = document.createElementNS(SVG_NS, "g");
    const particleGroup = document.createElementNS(SVG_NS, "g");
    svg.appendChild(edgeGroup);
    svg.appendChild(particleGroup);

    const nextParticles: Particle[] = [];
    const targetEls = body.querySelectorAll<HTMLElement>("[data-right-id]");

    const maxMetric = isSectorMode
      ? Math.max(
          ...rightStocks.map((s) =>
            weightMode === "value" ? s.traded_value_cr : Math.abs(s.est_flow_cr)
          ),
          1
        )
      : Math.max(
          ...rightSectors.map((sec) =>
            weightMode === "value"
              ? sectorTurnoverMap.map.get(sec.name) ?? 0
              : Math.abs(sec.net_flow_cr)
          ),
          1
        );

    targetEls.forEach((el) => {
      const id = el.dataset.rightId;
      const isIn = el.dataset.rightDir === "INFLOW";
      const metric = Number(el.dataset.rightMetric || "1");
      if (!id) return;

      const r = el.getBoundingClientRect();
      const x2 = r.left - rect.left - 2;
      const y2 = r.top + r.height / 2 - rect.top;

      const color = isIn ? INFLOW_COLOR : OUTFLOW_COLOR;
      const ratio = Math.min(1, metric / maxMetric);
      const baseW = 1.7 + ratio * 2.6;

      const pathNode = document.createElementNS(SVG_NS, "path");
      pathNode.setAttribute("d", bezierLink(x1, y1, x2, y2));
      pathNode.setAttribute("fill", "none");
      pathNode.setAttribute("stroke", color);
      pathNode.setAttribute("stroke-width", baseW.toFixed(2));
      pathNode.setAttribute("stroke-opacity", "0.52");
      pathNode.setAttribute("stroke-linecap", "round");
      pathNode.setAttribute("data-base-w", baseW.toFixed(2));
      pathNode.setAttribute("data-target-id", id);
      pathNode.style.transition = "stroke-opacity 150ms ease, stroke-width 150ms ease";
      edgeGroup.appendChild(pathNode);

      [
        [x1, y1],
        [x2, y2],
      ].forEach(([cx, cy]) => {
        const anchor = document.createElementNS(SVG_NS, "circle");
        anchor.setAttribute("cx", cx.toFixed(1));
        anchor.setAttribute("cy", cy.toFixed(1));
        anchor.setAttribute("r", "2.6");
        anchor.setAttribute("fill", color);
        anchor.setAttribute("data-target-id", id);
        edgeGroup.appendChild(anchor);
      });

      const len = pathNode.getTotalLength();
      if (len <= 0) return;

      const count = 2 + Math.round(ratio);
      const speed = 0.0026 + ratio * 0.0024;
      for (let i = 0; i < count; i++) {
        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("r", (2.6 + ratio * 1.4).toFixed(2));
        dot.setAttribute("fill", color);
        dot.setAttribute("stroke", "#fcfbf7");
        dot.setAttribute("stroke-width", "1.1");
        dot.setAttribute("data-target-id", id);
        particleGroup.appendChild(dot);
        nextParticles.push({
          pathNode,
          len,
          dot,
          t: (i / count + (isIn ? 0 : 0.5)) % 1,
          speed,
        });
      }
    });

    for (const p of nextParticles) {
      const pt = p.pathNode.getPointAtLength(p.t * p.len);
      p.dot.setAttribute("cx", pt.x.toFixed(1));
      p.dot.setAttribute("cy", pt.y.toFixed(1));
    }

    particlesRef.current = nextParticles;
    applyHighlight();
  };

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(rebuildLinks);
    return () => cancelAnimationFrame(raf);
  }, [isSectorMode, rightSectors, rightStocks, weightMode, selectedSector]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const ro = new ResizeObserver(() => rebuildLinks());
    ro.observe(body);
    return () => ro.disconnect();
  }, [isSectorMode, rightSectors, rightStocks, weightMode]);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (!pausedRef.current && !document.hidden) {
        for (const p of particlesRef.current) {
          p.t = (p.t + p.speed) % 1;
          const pt = p.pathNode.getPointAtLength(p.t * p.len);
          p.dot.setAttribute("cx", pt.x.toFixed(1));
          p.dot.setAttribute("cy", pt.y.toFixed(1));
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const hubIsInflow = isSectorMode
    ? (activeSectorObj?.net_flow_cr ?? 0) >= 0
    : netFlowCr >= 0;

  return (
    <section className="flow-panel">
      <div className="panel-head">
        <div>
          <div className="panel-title">The flow field</div>
          <div className="panel-sub">
            {isSectorMode
              ? `Showing ${selectedSector} flow into its constituent stocks. Click a stock for depth or return to ${selectedIndex}.`
              : `${selectedIndex} flow into sectors. Click any sector here or in the heatmap below to drill into its stocks.`}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            className="select-pill"
            value={selectedIndex}
            onChange={(e) => {
              setHoveredTarget(null);
              onSelectIndex(e.target.value as IndexKey);
            }}
            aria-label="Select index for flow field"
          >
            {availableIndices.map((idx) => (
              <option key={idx.key} value={idx.key}>
                {idx.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="pill-btn"
            onClick={() => setIsPaused((p) => !p)}
            title={isMarketLive ? "Toggle flow animation" : "Market closed (09:15–15:30 IST); flow paused automatically"}
          >
            {isPaused ? (isMarketLive ? "Resume flow" : "Market closed · Resume") : "Pause flow"}
          </button>
          <div className="switch">
            <button
              type="button"
              className={weightMode === "flow" ? "active" : ""}
              onClick={() => setWeightMode("flow")}
            >
              Net flow
            </button>
            <button
              type="button"
              className={weightMode === "value" ? "active" : ""}
              onClick={() => setWeightMode("value")}
            >
              Traded value
            </button>
          </div>
        </div>
      </div>

      <div ref={bodyRef} className="flow-body">
        <svg
          ref={svgRef}
          className="mapping-svg"
          aria-label={
            isSectorMode
              ? `Animated flow from ${selectedSector} to stocks`
              : `Animated flow from ${selectedIndex} index to sectors`
          }
        />

        {/* Left Column: Index (overview) OR Selected Sector (drill-down) */}
        <div className="flow-col">
          <div className="col-head">{isSectorMode ? "Selected sector" : "Index · net flow"}</div>
          <div className="hub-slot">
            <div ref={hubRef} className={`hub-card ${hubIsInflow ? "inflow" : "outflow"}`}>
              <div className="hub-kicker">
                {isSectorMode ? "SECTOR DRILL-DOWN" : "BENCHMARK INDEX"}
              </div>
              <div className="hub-name">{isSectorMode ? selectedSector : selectedIndex}</div>
              <div className={`hub-flow-val mono ${hubIsInflow ? "inflow" : "outflow"}`}>
                {isSectorMode
                  ? formatCr(activeSectorObj?.net_flow_cr ?? 0)
                  : formatCr(netFlowCr)}
              </div>
              <div className="hub-meta mono">
                {isSectorMode ? (
                  <>
                    <div>{activeSectorObj?.stock_count ?? rightStocks.length} stocks</div>
                    <div className={(activeSectorObj?.avg_change_pct ?? 0) >= 0 ? "inflow" : "outflow"}>
                      {formatPct(activeSectorObj?.avg_change_pct ?? 0)} avg
                    </div>
                  </>
                ) : (
                  <>
                    <div>{totalStocks} stocks tracked</div>
                    <div>
                      <span className="inflow">▲ {buyPressure} buy</span> ·{" "}
                      <span className="outflow">▼ {sellPressure} sell</span>
                    </div>
                  </>
                )}
              </div>
              {isSectorMode && (
                <button
                  type="button"
                  className="pill-btn"
                  style={{ marginTop: 12, width: "100%" }}
                  onClick={() => {
                    setHoveredTarget(null);
                    onSelectSector("ALL");
                  }}
                >
                  ← Back to {selectedIndex}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Middle Column: Clean Flow Field Grid */}
        <div className="river">
          <div className="col-head">
            Money flow paths{isSectorMode ? ` · ${selectedSector}` : ` · ${selectedIndex}`}
          </div>
          <div className="river-note">
            {isPaused
              ? isMarketLive
                ? "FLOW PAUSED"
                : "MARKET CLOSED · FLOW PAUSED"
              : isSectorMode
                ? hoveredTarget
                  ? `TRACING ${selectedSector} → ${hoveredTarget}`
                  : `${selectedSector} → STOCKS`
                : hoveredTarget
                  ? `${selectedIndex} → ${hoveredTarget}`
                  : "INDEX → SECTORS"}
          </div>
        </div>

        {/* Right Column: Sectors (overview) OR Stocks (drill-down) */}
        <div className="flow-col">
          <div className="col-head">
            {isSectorMode ? `${selectedSector} · stocks` : "Sectors · net flow"}
          </div>

          {!isSectorMode ? (
            <div className="sector-list">
              {rightSectors.map((sec) => {
                const secTurnover = sectorTurnoverMap.map.get(sec.name) ?? 0;
                const sharePct = (secTurnover / sectorTurnoverMap.totalTurnover) * 100;
                const isIn = sec.net_flow_cr >= 0;
                const isChosen = hoveredTarget === sec.name;
                const isDimmed = Boolean(hoveredTarget && hoveredTarget !== sec.name);
                const metric = weightMode === "value" ? secTurnover : Math.abs(sec.net_flow_cr);
                return (
                  <div
                    key={sec.name}
                    data-right-id={sec.name}
                    data-right-dir={isIn ? "INFLOW" : "OUTFLOW"}
                    data-right-metric={metric}
                    className={`sector-row ${isChosen ? "chosen" : ""} ${isDimmed ? "dimmed" : ""}`}
                    onMouseEnter={() => setHoveredTarget(sec.name)}
                    onMouseLeave={() => setHoveredTarget(null)}
                    onClick={() => {
                      setHoveredTarget(null);
                      onSelectSector(sec.name);
                    }}
                  >
                    <i
                      className="sector-mark"
                      style={{ background: isIn ? INFLOW_COLOR : OUTFLOW_COLOR }}
                    />
                    <div>
                      <div className="sector-name">{sec.name}</div>
                      <div className="sector-meta">
                        {sec.stock_count} stocks · {sharePct.toFixed(1)}% of value
                      </div>
                    </div>
                    <div>
                      <div className={`sector-value mono ${isIn ? "inflow" : "outflow"}`}>
                        {formatCr(sec.net_flow_cr).replace(" Cr", "")}
                      </div>
                      <div className="sector-pct mono">{formatPct(sec.avg_change_pct)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="stock-list">
              {rightStocks.length === 0 ? (
                <div className="empty-state" style={{ padding: "24px 8px" }}>
                  No matching stocks in {selectedSector}.
                </div>
              ) : (
                rightStocks.map((st) => {
                  const isIn = st.direction === "INFLOW";
                  const isChosen = hoveredTarget === st.symbol;
                  const isDimmed = Boolean(hoveredTarget && hoveredTarget !== st.symbol);
                  const metric = weightMode === "value" ? st.traded_value_cr : Math.abs(st.est_flow_cr);
                  return (
                    <div
                      key={st.symbol}
                      data-right-id={st.symbol}
                      data-right-dir={st.direction}
                      data-right-metric={metric}
                      className={`stock-row ${isIn ? "" : "neg"} ${isChosen ? "chosen" : ""} ${isDimmed ? "dimmed" : ""}`}
                      onMouseEnter={() => setHoveredTarget(st.symbol)}
                      onMouseLeave={() => setHoveredTarget(null)}
                      onClick={() => onSelectStock(st.symbol)}
                    >
                      <div>
                        <div className="stock-name">{st.symbol}</div>
                        <div className="stock-sector">
                          {st.sector} · {formatPrice(st.price)}
                        </div>
                      </div>
                      <div className="stock-numbers">
                        <span className={st.change_pct >= 0 ? "inflow" : "outflow"}>
                          {formatPct(st.change_pct)}
                        </span>
                        <div className={`stock-flow ${isIn ? "inflow" : "outflow"}`}>
                          {formatCr(st.est_flow_cr)}
                        </div>
                      </div>
                      <div className="bar">
                        <i style={{ width: `${st.pressure_pct}%` }} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flow-bottom">
        <div className="legend">
          <span>
            <i style={{ background: INFLOW_COLOR }} />
            Inflow path
          </span>
          <span>
            <i style={{ background: OUTFLOW_COLOR }} />
            Outflow path
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {isSectorMode && (
            <button
              type="button"
              className="pill-btn"
              onClick={() => {
                setHoveredTarget(null);
                onSelectSector("ALL");
              }}
            >
              ← All sectors ({selectedIndex})
            </button>
          )}
          <span>
            {isSectorMode
              ? "Hover a stock to trace its path · click stock for depth"
              : "Click any sector to view Sector → Stocks flow"}
          </span>
        </div>
      </div>
    </section>
  );
}
