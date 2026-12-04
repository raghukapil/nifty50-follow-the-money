import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SectorFlow, StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface FlowCanvasProps {
  totalStocks: number;
  buyPressure: number;
  sellPressure: number;
  netFlowCr: number;
  topSectors: SectorFlow[];
  topStocks: StockFlow[];
  selectedSector: string;
  isPaused: boolean;
  onSelectSector: (sector: string) => void;
  onSelectStock: (symbol: string) => void;
}

type HoveredEntity =
  | { type: "sector"; id: string }
  | { type: "stock"; id: string; sector: string }
  | null;

interface Particle {
  pathNode: SVGPathElement;
  len: number;
  dot: SVGCircleElement;
  t: number;
  speed: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function bezierHorizontal(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2;
  return `M ${x1.toFixed(1)},${y1.toFixed(1)} C ${mx.toFixed(1)},${y1.toFixed(1)} ${mx.toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

export default function FlowCanvas({
  totalStocks,
  buyPressure,
  sellPressure,
  netFlowCr,
  topSectors,
  topStocks,
  selectedSector,
  isPaused,
  onSelectSector,
  onSelectStock,
}: FlowCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hubRef = useRef<HTMLButtonElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const pausedRef = useRef(isPaused);
  const hoveredRef = useRef<HoveredEntity>(null);
  const [hovered, setHovered] = useState<HoveredEntity>(null);

  pausedRef.current = isPaused;
  hoveredRef.current = hovered;

  const applyHighlight = (h: HoveredEntity) => {
    const svg = svgRef.current;
    if (!svg) return;
    svg.querySelectorAll<SVGPathElement>(".edge-path").forEach((path) => {
      if (!h) {
        path.style.opacity = "";
        return;
      }
      const edgeSec = path.getAttribute("data-edge-sector");
      const edgeStock = path.getAttribute("data-edge-stock");
      const active =
        h.type === "sector"
          ? edgeSec === h.id
          : edgeStock === h.id || (!edgeStock && edgeSec === h.sector);
      path.style.opacity = active ? "1" : "0.12";
    });
    svg.querySelectorAll<SVGCircleElement>("circle").forEach((dot) => {
      if (!h) {
        dot.style.opacity = "1";
        return;
      }
      const edgeSec = dot.getAttribute("data-edge-sector");
      const edgeStock = dot.getAttribute("data-edge-stock");
      const active =
        h.type === "sector"
          ? edgeSec === h.id
          : edgeStock === h.id || (!edgeStock && edgeSec === h.sector);
      dot.style.opacity = active ? "1" : "0.12";
    });
  };

  useEffect(() => {
    applyHighlight(hovered);
  }, [hovered]);

  const rebuildEdges = () => {
    const container = containerRef.current;
    const hub = hubRef.current;
    const svg = svgRef.current;
    if (!container || !hub || !svg) return;

    const rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    const hubRect = hub.getBoundingClientRect();
    const hubX = hubRect.right - rect.left;
    const hubY = hubRect.top + hubRect.height / 2 - rect.top;

    const edgeGroup = document.createElementNS(SVG_NS, "g");
    const particleGroup = document.createElementNS(SVG_NS, "g");
    svg.appendChild(edgeGroup);
    svg.appendChild(particleGroup);

    const maxSecFlow = Math.max(...topSectors.map((s) => Math.abs(s.net_flow_cr)), 1);
    const maxStockFlow = Math.max(...topStocks.map((s) => Math.abs(s.est_flow_cr)), 1);

    const nextParticles: Particle[] = [];
    const sectorRightAnchor = new Map<string, [number, number]>();

    topSectors.forEach((sec) => {
      const el = container.querySelector<HTMLElement>(`[data-sector="${sec.name}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const leftX = r.left - rect.left;
      const midY = r.top + r.height / 2 - rect.top;
      const rightX = r.right - rect.left;
      sectorRightAnchor.set(sec.name, [rightX, midY]);

      const isIn = sec.direction === "INFLOW";
      const color = isIn ? "#059669" : "#DC2626";
      const ratio = Math.abs(sec.net_flow_cr) / maxSecFlow;
      const weight = 1.6 + ratio * 3.0;

      const pathNode = document.createElementNS(SVG_NS, "path");
      pathNode.setAttribute("d", bezierHorizontal(hubX, hubY, leftX, midY));
      pathNode.setAttribute("fill", "none");
      pathNode.setAttribute("stroke", color);
      pathNode.setAttribute("stroke-width", weight.toFixed(2));
      pathNode.setAttribute("stroke-opacity", "0.34");
      pathNode.setAttribute("class", "edge-path");
      pathNode.setAttribute("data-edge-sector", sec.name);
      edgeGroup.appendChild(pathNode);

      const len = pathNode.getTotalLength();
      if (len <= 0) return;
      const count = 2 + Math.round(ratio * 2);
      const speed = 0.0022 + ratio * 0.0024;
      for (let i = 0; i < count; i++) {
        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("r", (2.6 + ratio * 1.4).toFixed(2));
        dot.setAttribute("fill", color);
        dot.setAttribute("data-edge-sector", sec.name);
        particleGroup.appendChild(dot);
        nextParticles.push({ pathNode, len, dot, t: i / count, speed });
      }
    });

    topStocks.forEach((st) => {
      const el = container.querySelector<HTMLElement>(`[data-stock="${st.symbol}"]`);
      const src = sectorRightAnchor.get(st.sector);
      if (!el || !src) return;
      const r = el.getBoundingClientRect();
      const targetX = r.left - rect.left;
      const targetY = r.top + r.height / 2 - rect.top;

      const isIn = st.direction === "INFLOW";
      const color = isIn ? "#059669" : "#DC2626";
      const ratio = Math.abs(st.est_flow_cr) / maxStockFlow;
      const weight = 1.4 + ratio * 2.4;

      const pathNode = document.createElementNS(SVG_NS, "path");
      pathNode.setAttribute("d", bezierHorizontal(src[0], src[1], targetX, targetY));
      pathNode.setAttribute("fill", "none");
      pathNode.setAttribute("stroke", color);
      pathNode.setAttribute("stroke-width", weight.toFixed(2));
      pathNode.setAttribute("stroke-opacity", "0.38");
      pathNode.setAttribute("class", "edge-path");
      pathNode.setAttribute("data-edge-sector", st.sector);
      pathNode.setAttribute("data-edge-stock", st.symbol);
      edgeGroup.appendChild(pathNode);

      const len = pathNode.getTotalLength();
      if (len <= 0) return;
      const count = 2;
      const speed = 0.0028 + ratio * 0.0024;
      for (let i = 0; i < count; i++) {
        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("r", (2.4 + ratio * 1.3).toFixed(2));
        dot.setAttribute("fill", color);
        dot.setAttribute("data-edge-sector", st.sector);
        dot.setAttribute("data-edge-stock", st.symbol);
        particleGroup.appendChild(dot);
        nextParticles.push({ pathNode, len, dot, t: (i / count + 0.15) % 1, speed });
      }
    });

    for (const p of nextParticles) {
      const pt = p.pathNode.getPointAtLength(p.t * p.len);
      p.dot.setAttribute("cx", pt.x.toFixed(1));
      p.dot.setAttribute("cy", pt.y.toFixed(1));
    }
    particlesRef.current = nextParticles;
    applyHighlight(hoveredRef.current);
  };

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(rebuildEdges);
    return () => cancelAnimationFrame(raf);
  }, [topSectors, topStocks, selectedSector, netFlowCr]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => rebuildEdges());
    ro.observe(container);
    return () => ro.disconnect();
  }, [topSectors, topStocks]);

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

  return (
    <div className="flow-scroll">
      <div ref={containerRef} className="flow-canvas">
        <svg
          ref={svgRef}
          className="flow-svg"
          aria-label="Animated Nifty 50 market to sector to stock money flow"
        />

        {/* Left Column: NIFTY 50 Hub */}
        <div className="hub-col">
          <button
            ref={hubRef}
            type="button"
            className="hub-node"
            onClick={() => onSelectSector("ALL")}
            title="Click to show all sectors"
          >
            <span className="hub-title">NIFTY 50</span>
            <span className="hub-sub">{totalStocks} STOCKS</span>
            <span className={`hub-net mono ${netFlowCr >= 0 ? "inflow-text" : "outflow-text"}`}>
              {formatCr(netFlowCr)}
            </span>
          </button>
          <div className="hub-breadth mono">
            <span className="inflow-text">▲ {buyPressure} BUY PRESSURE</span>
            <span className="outflow-text">▼ {sellPressure} SELL PRESSURE</span>
          </div>
        </div>

        {/* Middle Column: Top 6 Sectors */}
        <div className="sector-col">
          {topSectors.map((sec) => {
            const isIn = sec.direction === "INFLOW";
            const isSelected = selectedSector === sec.name;
            return (
              <button
                key={sec.name}
                type="button"
                data-sector={sec.name}
                className={`flow-node ${isIn ? "inflow" : "outflow"} ${isSelected ? "selected" : ""}`}
                onClick={() => onSelectSector(selectedSector === sec.name ? "ALL" : sec.name)}
                onMouseEnter={() => setHovered({ type: "sector", id: sec.name })}
                onMouseLeave={() => setHovered(null)}
              >
                <div className="node-row">
                  <span className="node-name">{sec.name}</span>
                  <span className={`mono ${sec.avg_change_pct >= 0 ? "inflow-text" : "outflow-text"}`} style={{ fontSize: 12, fontWeight: 700 }}>
                    {formatPct(sec.avg_change_pct)}
                  </span>
                </div>
                <div className="node-row node-sub mono">
                  <span>{sec.stock_count} STOCKS · {sec.direction}</span>
                  <span className={isIn ? "inflow-text" : "outflow-text"}>{formatCr(sec.net_flow_cr)}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right Column: Top 6 Stocks */}
        <div className="stock-col">
          {topStocks.length === 0 ? (
            <div className="flow-node" style={{ margin: "auto 0", textAlign: "center", color: "#64748b", fontSize: 12 }}>
              No stocks match this filter.
            </div>
          ) : (
            topStocks.map((st) => {
              const isIn = st.direction === "INFLOW";
              return (
                <button
                  key={st.symbol}
                  type="button"
                  data-stock={st.symbol}
                  className={`flow-node ${isIn ? "inflow" : "outflow"}`}
                  onClick={() => onSelectStock(st.symbol)}
                  onMouseEnter={() => setHovered({ type: "stock", id: st.symbol, sector: st.sector })}
                  onMouseLeave={() => setHovered(null)}
                >
                  <div className="node-row">
                    <span className="node-name">{st.symbol}</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: "#0f172a", whiteSpace: "nowrap" }}>
                      {formatPrice(st.price)}{" "}
                      <span className={st.change_pct >= 0 ? "inflow-text" : "outflow-text"}>
                        ({formatPct(st.change_pct)})
                      </span>
                    </span>
                  </div>
                  <div className="node-row node-sub mono">
                    <span>{st.sector}</span>
                    <span className={isIn ? "inflow-text" : "outflow-text"}>{formatCr(st.est_flow_cr)}</span>
                  </div>
                  <div className="pressure-track">
                    <div
                      className={`pressure-fill ${isIn ? "inflow" : "outflow"}`}
                      style={{ width: `${st.pressure_pct}%` }}
                    />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
