import React, { useEffect, useMemo, useRef, useState } from "react";
import { SectorFlow, StockFlow } from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

interface FlowFieldProps {
  indexLabel: string;
  /** Market-wide net flow from the backend (breadth.net_flow_cr, all stocks).
   * The index node must show this single source of truth — NOT the sum of
   * the <=12 stocks drawn on the canvas, which understates the total. */
  indexNetFlowCr: number;
  sectors: SectorFlow[];
  stocks: StockFlow[];
  focusSector: string | null;
  selectedSymbol: string | null;
  isPaused: boolean;
  replayNonce: number;
  onToggleSector: (sector: string) => void;
  onToggleStock: (symbol: string) => void;
}

interface Edge {
  key: string;
  sec: string;
  stIdx: number | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  f: number;
  M: number;
  big: boolean;
}

interface CanvasColors {
  inCol: string;
  outCol: string;
  ink: string;
  mute: string;
  panel: string;
  hi: string;
  dark: boolean;
}

type HoveredTarget =
  | { kind: "sector"; secName: string }
  | { kind: "stock"; symbol: string; sector: string }
  | null;

type HoverTooltipState =
  | {
      kind: "sector";
      sector: SectorFlow;
      x: number;
      y: number;
      w: number;
      h: number;
    }
  | {
      kind: "stock";
      stock: StockFlow;
      x: number;
      y: number;
      w: number;
      h: number;
    }
  | null;

function fmtFlow(n: number): string {
  const sign = n >= 0 ? "+" : "−";
  const abs = Math.abs(n);
  return `${sign}₹${abs.toLocaleString("en-IN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} Cr`;
}

function withAlpha(color: string, alpha: number): string {
  const c = color.trim();
  const clamped = Math.max(0, Math.min(1, alpha));
  if (c.startsWith("#")) {
    let hex = c.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${clamped})`;
      }
    }
  }
  const rgbMatch = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${clamped})`;
  }
  return c;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 2 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

function isLightMode(lightMq: MediaQueryList): boolean {
  const theme = document.documentElement.dataset.theme;
  if (theme === "light") return true;
  if (theme === "dark") return false;
  return lightMq.matches;
}

export default function FlowField({
  indexLabel,
  indexNetFlowCr,
  sectors,
  stocks,
  focusSector,
  selectedSymbol,
  isPaused,
  replayNonce,
  onToggleSector,
  onToggleStock,
}: FlowFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltipState>(null);
  const lastHoverKeyRef = useRef<string>("");

  // Keep the canvas clean & uncluttered:
  // - Focused: 1 sector + up to 12 of its strongest stocks
  // - Overview: top 5 sectors by |net_flow_cr|, with 2-4 top stocks grouped contiguously per sector (max 12 stocks)
  const { canvasSectors, canvasStocks } = useMemo(() => {
    if (focusSector) {
      const secObj = sectors.find((s) => s.name === focusSector);
      const secStocks = [...stocks]
        .filter((s) => s.sector === focusSector)
        .sort((a, b) => Math.abs(b.est_flow_cr) - Math.abs(a.est_flow_cr))
        .slice(0, 12);
      return {
        canvasSectors: secObj ? [secObj] : [],
        canvasStocks: secStocks,
      };
    }

    const topSecs = [...sectors]
      .filter((sec) => stocks.some((st) => st.sector === sec.name))
      .sort((a, b) => Math.abs(b.net_flow_cr) - Math.abs(a.net_flow_cr))
      .slice(0, 5);

    const perSectorCap = topSecs.length <= 3 ? 4 : 2;
    const groupedStocks: StockFlow[] = [];
    for (const sec of topSecs) {
      const inSec = [...stocks]
        .filter((st) => st.sector === sec.name)
        .sort((a, b) => Math.abs(b.est_flow_cr) - Math.abs(a.est_flow_cr))
        .slice(0, perSectorCap);
      groupedStocks.push(...inSec);
    }

    return {
      canvasSectors: topSecs,
      canvasStocks: groupedStocks.slice(0, 12),
    };
  }, [stocks, sectors, focusSector]);

  const stateRef = useRef({
    indexLabel,
    indexNetFlowCr,
    sectors: canvasSectors,
    stocks: canvasStocks,
    focusSector,
    selectedSymbol,
    isPaused,
    hovered: null as HoveredTarget,
    cur: canvasStocks.map((s) => s.est_flow_cr),
    tgt: canvasStocks.map((s) => s.est_flow_cr),
    particles: {} as Record<string, number[]>,
    layout: {
      W: 0,
      H: 0,
      xi: 90,
      xs: 420,
      xr: 720,
      secW: 152,
      secH: 44,
      stockW: 156,
      stockH: 30,
      sy: {} as Record<string, number>,
      stY: [] as number[],
    },
    colors: {
      inCol: "#38F0C8",
      outCol: "#FF6B81",
      ink: "#E4F4F1",
      mute: "#82A7B0",
      panel: "#0C2631",
      hi: "#FFD166",
      dark: true,
    } as CanvasColors,
  });

  // Sync latest props into mutable ref for smooth 60fps loop
  useEffect(() => {
    const st = stateRef.current;
    const prevBySym = new Map<string, number>();
    st.stocks.forEach((s, idx) => {
      prevBySym.set(s.symbol, st.cur[idx] ?? s.est_flow_cr);
    });

    st.indexLabel = indexLabel;
    st.indexNetFlowCr = indexNetFlowCr;
    st.sectors = canvasSectors;
    st.stocks = canvasStocks;
    st.focusSector = focusSector;
    st.selectedSymbol = selectedSymbol;
    st.isPaused = isPaused;
    st.tgt = canvasStocks.map((s) => s.est_flow_cr);
    st.cur = canvasStocks.map((s) => prevBySym.get(s.symbol) ?? 0);
  }, [indexLabel, indexNetFlowCr, canvasSectors, canvasStocks, focusSector, selectedSymbol, isPaused]);

  // Reset easing on replay
  useEffect(() => {
    if (replayNonce === 0) return;
    const st = stateRef.current;
    st.cur = st.stocks.map(() => 0);
    st.particles = {};
  }, [replayNonce]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const rm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const lightMq = window.matchMedia("(prefers-color-scheme: light)");

    const readColors = () => {
      const cs = getComputedStyle(document.documentElement);
      const getVar = (name: string) => cs.getPropertyValue(name).trim();
      const light = isLightMode(lightMq);
      stateRef.current.colors = {
        inCol: getVar("--in") || (light ? "#067f6b" : "#38F0C8"),
        outCol: getVar("--out") || (light ? "#d03452" : "#FF6B81"),
        ink: getVar("--ink") || (light ? "#082631" : "#E4F4F1"),
        mute: getVar("--mute") || (light ? "#52717a" : "#82A7B0"),
        panel: getVar("--panel") || (light ? "#ffffff" : "#0C2631"),
        hi: getVar("--hi") || (light ? "#a86f00" : "#FFD166"),
        dark: !light,
      };
    };

    const resize = () => {
      const r = cv.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.floor(r.width * dpr));
      cv.height = Math.max(1, Math.floor(r.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stateRef.current.layout.W = r.width;
      stateRef.current.layout.H = r.height;
      readColors();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    lightMq.addEventListener("change", readColors);

    const mo = new MutationObserver(() => {
      readColors();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    resize();

    const pick = (ev: PointerEvent | MouseEvent) => {
      const r = cv.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      const { sectors: secs, stocks: stks, layout: L } = stateRef.current;

      for (const s of secs) {
        const sy = L.sy[s.name];
        if (
          sy !== undefined &&
          x >= L.xs - L.secW / 2 - 4 &&
          x <= L.xs + L.secW / 2 + 4 &&
          Math.abs(y - sy) <= L.secH / 2 + 4
        ) {
          return {
            kind: "sector" as const,
            sector: s,
            anchorX: L.xs,
            anchorY: sy,
          };
        }
      }

      if (x >= L.xr - 8 && x <= L.xr + L.stockW + 6) {
        let best = -1;
        let bestDist = L.stockH / 2 + 5;
        L.stY.forEach((sy, idx) => {
          const d = Math.abs(sy - y);
          if (d < bestDist) {
            bestDist = d;
            best = idx;
          }
        });
        if (best >= 0 && stks[best]) {
          return {
            kind: "stock" as const,
            stock: stks[best],
            anchorX: L.xr,
            anchorY: L.stY[best],
          };
        }
      }
      return null;
    };

    const clearHover = () => {
      stateRef.current.hovered = null;
      cv.style.cursor = "default";
      if (lastHoverKeyRef.current !== "") {
        lastHoverKeyRef.current = "";
        setHoverTooltip(null);
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const hit = pick(ev);
      if (!hit) {
        clearHover();
        return;
      }

      cv.style.cursor = "pointer";
      const { W, H } = stateRef.current.layout;

      if (hit.kind === "sector") {
        stateRef.current.hovered = { kind: "sector", secName: hit.sector.name };
        const key = `sec:${hit.sector.name}`;
        if (lastHoverKeyRef.current !== key) {
          lastHoverKeyRef.current = key;
          setHoverTooltip({
            kind: "sector",
            sector: hit.sector,
            x: hit.anchorX,
            y: hit.anchorY,
            w: W,
            h: H,
          });
        }
      } else {
        stateRef.current.hovered = {
          kind: "stock",
          symbol: hit.stock.symbol,
          sector: hit.stock.sector,
        };
        const key = `st:${hit.stock.symbol}`;
        if (lastHoverKeyRef.current !== key) {
          lastHoverKeyRef.current = key;
          setHoverTooltip({
            kind: "stock",
            stock: hit.stock,
            x: hit.anchorX,
            y: hit.anchorY,
            w: W,
            h: H,
          });
        }
      }
    };

    const onClick = (ev: MouseEvent) => {
      const hit = pick(ev);
      if (!hit) return;
      if (hit.kind === "sector") {
        onToggleSector(hit.sector.name);
      } else {
        onToggleStock(hit.stock.symbol);
      }
    };

    cv.addEventListener("pointermove", onPointerMove);
    cv.addEventListener("pointerleave", clearHover);
    cv.addEventListener("click", onClick);

    const drawGlassCard = (
      x: number,
      y: number,
      w: number,
      h: number,
      radius: number,
      accentCol: string,
      opts: { active?: boolean; hovered?: boolean; alpha?: number }
    ) => {
      const C = stateRef.current.colors;
      const isHighlighted = Boolean(opts.active || opts.hovered);
      const cardAlpha = opts.alpha ?? 1;

      ctx.save();
      ctx.globalAlpha = cardAlpha;
      ctx.shadowColor = isHighlighted
        ? withAlpha(accentCol, C.dark ? 0.42 : 0.28)
        : C.dark
          ? "rgba(0, 0, 0, 0.38)"
          : "rgba(8, 38, 49, 0.14)";
      ctx.shadowBlur = isHighlighted ? 18 : 12;
      ctx.shadowOffsetY = isHighlighted ? 4 : 3;

      const grad = ctx.createLinearGradient(x, y, x, y + h);
      if (C.dark) {
        grad.addColorStop(0, withAlpha(C.panel, isHighlighted ? 0.88 : 0.72));
        grad.addColorStop(1, withAlpha(C.panel, isHighlighted ? 0.72 : 0.56));
      } else {
        grad.addColorStop(0, withAlpha(C.panel, isHighlighted ? 0.94 : 0.84));
        grad.addColorStop(1, withAlpha(C.panel, isHighlighted ? 0.82 : 0.68));
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, radius);
      ctx.fill();

      // Clear shadow before border & specular highlight
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.strokeStyle = isHighlighted
        ? accentCol
        : withAlpha(accentCol, C.dark ? 0.42 : 0.36);
      ctx.lineWidth = isHighlighted ? 1.8 : 1.1;
      ctx.stroke();

      // Subtle top-edge glass specular sheen
      ctx.strokeStyle = C.dark
        ? "rgba(255, 255, 255, 0.16)"
        : "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + radius * 0.7, y + 1);
      ctx.lineTo(x + w - radius * 0.7, y + 1);
      ctx.stroke();
      ctx.restore();
    };

    let rafId = 0;
    const drawFrame = () => {
      const st = stateRef.current;
      const { layout: L, colors: C, sectors: secs, stocks: stks, hovered } = st;
      const W = L.W;
      const H = L.H;

      // Ease values smoothly toward target
      const ease = rm.matches ? 1 : 0.045;
      for (let i = 0; i < st.cur.length; i++) {
        st.cur[i] += (st.tgt[i] - st.cur[i]) * ease;
      }

      if (W > 0 && H > 0 && stks.length > 0 && secs.length > 0) {
        const xsNarrow = W < 440;
        const sm = W < 620;
        const iw = xsNarrow ? 64 : sm ? 76 : 122;
        L.secW = xsNarrow ? 92 : sm ? 108 : 154;
        L.secH = sm ? 38 : 44;
        L.stockW = xsNarrow ? 88 : sm ? 104 : 162;

        const n = stks.length;
        const top = 32;
        const gap = n > 1 ? (H - top - 52) / (n - 1) : 0;
        L.stockH = n > 1 ? Math.min(32, Math.max(22, gap - 6)) : 32;
        L.stY = stks.map((_, i) => (n === 1 ? H / 2 : top + i * gap));

        L.xi = xsNarrow ? 38 : sm ? 46 : 88;
        L.xs = W * (xsNarrow ? 0.42 : sm ? 0.44 : 0.465);
        L.xr = W - (xsNarrow ? L.stockW + 6 : sm ? L.stockW + 10 : L.stockW + 16);

        const secCurMap = new Map<string, number>();
        const secTgtMap = new Map<string, number>();
        secs.forEach((s) => {
          secCurMap.set(s.name, 0);
          secTgtMap.set(s.name, 0);
        });
        stks.forEach((d, i) => {
          secCurMap.set(d.sector, (secCurMap.get(d.sector) ?? 0) + (st.cur[i] ?? 0));
          secTgtMap.set(d.sector, (secTgtMap.get(d.sector) ?? 0) + (st.tgt[i] ?? 0));
        });

        L.sy = {};
        secs.forEach((s) => {
          const ys = L.stY.filter((_, i) => stks[i].sector === s.name);
          L.sy[s.name] = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : H / 2;
        });

        const idxM = Math.max(...secs.map((s) => Math.abs(secTgtMap.get(s.name) ?? 0)), 1);
        const stM = Math.max(...st.tgt.map(Math.abs), 1);

        const edges: Edge[] = [];
        secs.forEach((s) => {
          edges.push({
            key: `sec:${s.name}`,
            sec: s.name,
            stIdx: null,
            x0: L.xi + iw / 2,
            y0: H / 2,
            x1: L.xs - L.secW / 2,
            y1: L.sy[s.name],
            f: secCurMap.get(s.name) ?? 0,
            M: idxM,
            big: true,
          });
        });
        stks.forEach((d, i) => {
          edges.push({
            key: `st:${d.symbol}`,
            sec: d.sector,
            stIdx: i,
            x0: L.xs + L.secW / 2,
            y0: L.sy[d.sector],
            x1: L.xr,
            y1: L.stY[i],
            f: st.cur[i] ?? 0,
            M: stM,
            big: false,
          });
        });

        ctx.clearRect(0, 0, W, H);
        ctx.textBaseline = "middle";

        const selIdx = st.selectedSymbol
          ? stks.findIndex((d) => d.symbol === st.selectedSymbol)
          : -1;
        // Index-node total = backend breadth.net_flow_cr (ALL stocks).
        // The animated per-stock values (st.cur) drive edge widths only;
        // summing the <=12 drawn stocks here used to understate the total.
        const net = st.indexNetFlowCr;
        const idxCol = net >= 0 ? C.inCol : C.outCol;

        for (const e of edges) {
          const pos = e.f >= 0;
          const col = pos ? C.inCol : C.outCol;
          const dx = e.x1 - e.x0;
          const q = Math.sqrt(Math.min(1, Math.abs(e.f) / e.M));

          let al = 1;
          if (st.focusSector && e.sec !== st.focusSector) al = 0.1;
          if (selIdx >= 0) {
            const matchesSel =
              e.stIdx === selIdx || (e.stIdx === null && e.sec === stks[selIdx].sector);
            al = matchesSel ? 1 : Math.min(al, 0.14);
          }

          let isHoveredEdge = false;
          if (hovered) {
            if (hovered.kind === "sector") {
              isHoveredEdge = e.sec === hovered.secName;
            } else {
              const stMatch = e.stIdx !== null && stks[e.stIdx]?.symbol === hovered.symbol;
              const parentMatch = e.stIdx === null && e.sec === hovered.sector;
              isHoveredEdge = stMatch || parentMatch;
            }
            if (!isHoveredEdge) {
              al = Math.min(al, 0.18);
            } else {
              al = 1;
            }
          }

          const lw = 1.2 + (e.big ? 10 : 6) * q;
          const startCol = e.big ? idxCol : (secCurMap.get(e.sec) ?? 0) >= 0 ? C.inCol : C.outCol;
          const streamGrad = ctx.createLinearGradient(e.x0, e.y0, e.x1, e.y1);
          streamGrad.addColorStop(0, withAlpha(startCol, isHoveredEdge ? 0.55 : 0.25));
          streamGrad.addColorStop(1, withAlpha(col, isHoveredEdge ? 0.85 : 0.45));

          ctx.globalCompositeOperation = "source-over";
          ctx.lineCap = "round";

          // Soft ambient outer stream halo
          ctx.globalAlpha = (isHoveredEdge ? 0.28 : 0.12) * al;
          ctx.strokeStyle = col;
          ctx.lineWidth = lw * 1.9;
          ctx.beginPath();
          ctx.moveTo(e.x0, e.y0);
          ctx.bezierCurveTo(e.x0 + dx / 2, e.y0, e.x1 - dx / 2, e.y1, e.x1, e.y1);
          ctx.stroke();

          // Crisp gradient core stream
          ctx.globalAlpha = (isHoveredEdge ? 0.9 : 0.55) * al;
          ctx.strokeStyle = streamGrad;
          ctx.lineWidth = isHoveredEdge ? lw * 1.15 : lw;
          ctx.beginPath();
          ctx.moveTo(e.x0, e.y0);
          ctx.bezierCurveTo(e.x0 + dx / 2, e.y0, e.x1 - dx / 2, e.y1, e.x1, e.y1);
          ctx.stroke();

          const pCount = Math.round((e.big ? 16 : 8) * q) + (Math.abs(e.f) > 0.5 ? 1 : 0);
          const pArr = st.particles[e.key] || (st.particles[e.key] = []);
          while (pArr.length < pCount) pArr.push(Math.random());
          pArr.length = pCount;

          ctx.fillStyle = col;
          ctx.globalAlpha = (isHoveredEdge ? 1 : 0.9) * al;
          ctx.globalCompositeOperation = C.dark ? "lighter" : "source-over";
          const shouldMove = !st.isPaused && !rm.matches && !document.hidden;

          for (let k = 0; k < pCount; k++) {
            if (shouldMove) {
              pArr[k] = (pArr[k] + (pos ? 1 : -1) * (0.0022 + 0.0016 * (k % 4)) + 1) % 1;
            }
            const t = pArr[k];
            const u = 1 - t;
            const x =
              u * u * u * e.x0 +
              3 * u * u * t * (e.x0 + dx / 2) +
              3 * u * t * t * (e.x1 - dx / 2) +
              t * t * t * e.x1;
            const y =
              u * u * u * e.y0 +
              3 * u * u * t * e.y0 +
              3 * u * t * t * e.y1 +
              t * t * t * e.y1;
            ctx.beginPath();
            ctx.arc(x, y, (isHoveredEdge ? 1.8 : 1.3) + lw * 0.14, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = 1;

        // Index Node (left frosted glass card)
        const ih = 64;
        const cx = L.xi;
        drawGlassCard(cx - iw / 2, H / 2 - ih / 2, iw, ih, 14, idxCol, { active: true });

        ctx.fillStyle = C.ink;
        ctx.textAlign = "center";
        ctx.font = `700 ${sm ? 11 : 13}px "Bricolage Grotesque", system-ui`;
        ctx.fillText(truncateText(ctx, st.indexLabel, iw - 14), cx, H / 2 - 9);

        ctx.fillStyle = idxCol;
        ctx.font = `600 ${sm ? 10 : 12}px "JetBrains Mono", monospace`;
        ctx.fillText(fmtFlow(net).replace(" Cr", "Cr"), cx, H / 2 + 11);

        // Sector Nodes (middle frosted glass cards)
        secs.forEach((s) => {
          const v = secCurMap.get(s.name) ?? 0;
          const y = L.sy[s.name];
          const on = st.focusSector === s.name;
          const isHov = hovered?.kind === "sector" && hovered.secName === s.name;
          const isLinkedHov = hovered?.kind === "stock" && hovered.sector === s.name;
          const dim =
            (st.focusSector && !on) ||
            (hovered && !isHov && !isLinkedHov && !on);

          const col = v >= 0 ? C.inCol : C.outCol;
          const cardX = L.xs - L.secW / 2;
          const cardY = y - L.secH / 2;

          drawGlassCard(cardX, cardY, L.secW, L.secH, 12, on ? C.hi : col, {
            active: on,
            hovered: isHov || isLinkedHov,
            alpha: dim ? 0.38 : 1,
          });

          ctx.save();
          ctx.globalAlpha = dim ? 0.38 : 1;

          // Status dot
          ctx.fillStyle = on ? C.hi : col;
          ctx.beginPath();
          ctx.arc(cardX + 13, y, 4, 0, Math.PI * 2);
          ctx.fill();

          // Sector label & net flow
          ctx.textAlign = "left";
          ctx.fillStyle = C.ink;
          ctx.font = `600 ${sm ? 10.5 : 12}px "Inter", "Bricolage Grotesque", system-ui`;
          ctx.fillText(truncateText(ctx, s.name, L.secW - 28), cardX + 23, y - 7);

          ctx.fillStyle = col;
          ctx.font = `600 ${sm ? 9.5 : 11}px "JetBrains Mono", monospace`;
          ctx.fillText(fmtFlow(v).replace(" Cr", "Cr"), cardX + 23, y + 9);
          ctx.restore();
        });

        // Stock Nodes (right frosted glass pills)
        stks.forEach((d, i) => {
          const y = L.stY[i];
          const v = st.cur[i] ?? 0;
          const isSel = selIdx === i;
          const isHov = hovered?.kind === "stock" && hovered.symbol === d.symbol;
          const isSecHov = hovered?.kind === "sector" && hovered.secName === d.sector;
          const dim =
            (st.focusSector && d.sector !== st.focusSector) ||
            (selIdx >= 0 && selIdx !== i && d.sector !== stks[selIdx].sector) ||
            (hovered && !isHov && !isSecHov && !isSel);

          const col = v >= 0 ? C.inCol : C.outCol;
          const pillX = L.xr;
          const pillY = y - L.stockH / 2;

          drawGlassCard(pillX, pillY, L.stockW, L.stockH, 10, isSel ? C.hi : col, {
            active: isSel,
            hovered: isHov || isSecHov,
            alpha: dim ? 0.34 : 1,
          });

          ctx.save();
          ctx.globalAlpha = dim ? 0.34 : 1;

          // Glow dot
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(pillX + 11, y, isSel || isHov ? 4.2 : 3.2, 0, Math.PI * 2);
          ctx.fill();

          // Symbol
          ctx.textAlign = "left";
          ctx.fillStyle = C.ink;
          ctx.font = `${isSel || isHov ? 700 : 600} ${sm ? 10 : 11.5}px "Inter", "Bricolage Grotesque", system-ui`;
          ctx.fillText(
            truncateText(ctx, d.symbol, sm ? L.stockW - 22 : 74),
            pillX + 20,
            sm ? y : y - 5
          );

          if (!sm) {
            ctx.fillStyle = C.mute;
            ctx.font = '500 10px "JetBrains Mono", monospace';
            ctx.fillText(fmtFlow(v).replace(" Cr", "Cr"), pillX + 20, y + 7);

            ctx.textAlign = "right";
            ctx.fillStyle = d.change_pct >= 0 ? C.inCol : C.outCol;
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.fillText(formatPct(d.change_pct), pillX + L.stockW - 9, y);
          }

          ctx.restore();
        });
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(drawFrame);
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      lightMq.removeEventListener("change", readColors);
      cv.removeEventListener("pointermove", onPointerMove);
      cv.removeEventListener("pointerleave", clearHover);
      cv.removeEventListener("click", onClick);
    };
  }, [onToggleSector, onToggleStock]);

  const tooltipStyle = useMemo<React.CSSProperties>(() => {
    if (!hoverTooltip) return {};
    const { x, y, w, h, kind } = hoverTooltip;
    const clampedY = Math.max(54, Math.min(h - 90, y));
    if (w < 500) {
      return {
        position: "absolute",
        pointerEvents: "none",
        left: "14px",
        top: "14px",
        transform: "none",
        zIndex: 10,
      };
    }
    if (kind === "stock") {
      return {
        position: "absolute",
        pointerEvents: "none",
        left: `${Math.max(210, x - 14)}px`,
        top: `${clampedY}px`,
        transform: "translate(-100%, -50%)",
        zIndex: 10,
      };
    }
    const placeRight = x < w * 0.55;
    return {
      position: "absolute",
      pointerEvents: "none",
      left: `${placeRight ? x + 84 : x - 84}px`,
      top: `${clampedY}px`,
      transform: placeRight ? "translate(0, -50%)" : "translate(-100%, -50%)",
      zIndex: 10,
    };
  }, [hoverTooltip]);

  return (
    <div className="field flowfield-wrap">
      <canvas
        ref={canvasRef}
        aria-label="Animated flow of money from the index to sectors to stocks"
        role="img"
      />

      {hoverTooltip && (
        <div className="flow-tooltip glass-strong" style={tooltipStyle}>
          {hoverTooltip.kind === "sector" ? (
            <>
              <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 4, color: "var(--ink)" }}>
                {hoverTooltip.sector.name}
              </div>
              <div style={{ display: "grid", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Net Flow</span>
                  <strong className={hoverTooltip.sector.net_flow_cr >= 0 ? "up" : "dn"}>
                    {formatCr(hoverTooltip.sector.net_flow_cr)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Avg Change</span>
                  <strong className={hoverTooltip.sector.avg_change_pct >= 0 ? "up" : "dn"}>
                    {formatPct(hoverTooltip.sector.avg_change_pct)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Stocks</span>
                  <strong style={{ color: "var(--ink)" }}>
                    {hoverTooltip.sector.stock_count}
                  </strong>
                </div>
              </div>
              <div style={{ marginTop: 5, fontSize: 10, color: "var(--mute)" }}>
                {focusSector === hoverTooltip.sector.name
                  ? "Click to show all sectors"
                  : "Click to focus sector"}
              </div>
            </>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  gap: 10,
                  marginBottom: 4,
                }}
              >
                <strong style={{ fontSize: 12.5, color: "var(--ink)" }}>
                  {hoverTooltip.stock.symbol}
                </strong>
                <span style={{ fontSize: 10.5, color: "var(--mute)" }}>
                  {hoverTooltip.stock.sector}
                </span>
              </div>
              <div style={{ display: "grid", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Price</span>
                  <strong style={{ color: "var(--ink)" }}>
                    {formatPrice(hoverTooltip.stock.price)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Change</span>
                  <strong className={hoverTooltip.stock.change_pct >= 0 ? "up" : "dn"}>
                    {formatPct(hoverTooltip.stock.change_pct)}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
                  <span style={{ color: "var(--mute)" }}>Est. Flow</span>
                  <strong className={hoverTooltip.stock.est_flow_cr >= 0 ? "up" : "dn"}>
                    {formatCr(hoverTooltip.stock.est_flow_cr)}
                  </strong>
                </div>
              </div>
              <div style={{ marginTop: 5, fontSize: 10, color: "var(--in)" }}>
                Click to inspect
              </div>
            </>
          )}
        </div>
      )}

      <div className="hint flow-hint glass-strong">
        Click a sector to focus · Click a stock to inspect
        {isPaused ? " · Flow paused" : ""}
      </div>
    </div>
  );
}
