import React, { useEffect, useMemo, useRef } from "react";
import { SectorFlow, StockFlow } from "../types";

interface FlowFieldProps {
  indexLabel: string;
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

function fmtFlow(n: number): string {
  const sign = n >= 0 ? "+" : "−";
  const abs = Math.abs(n);
  return `${sign}₹${abs.toLocaleString("en-IN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} Cr`;
}

export default function FlowField({
  indexLabel,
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

  // Keep the canvas clean & uncluttered:
  // - Focused: 1 sector + up to 12 of its strongest stocks
  // - Overview: top 5 sectors by |net_flow_cr|, with 2-3 top stocks grouped contiguously per sector (max 12 stocks)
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
    sectors: canvasSectors,
    stocks: canvasStocks,
    focusSector,
    selectedSymbol,
    isPaused,
    cur: canvasStocks.map((s) => s.est_flow_cr),
    tgt: canvasStocks.map((s) => s.est_flow_cr),
    particles: {} as Record<string, number[]>,
    layout: {
      W: 0,
      H: 0,
      xi: 92,
      xs: 400,
      xr: 700,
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
    st.sectors = canvasSectors;
    st.stocks = canvasStocks;
    st.focusSector = focusSector;
    st.selectedSymbol = selectedSymbol;
    st.isPaused = isPaused;
    st.tgt = canvasStocks.map((s) => s.est_flow_cr);
    st.cur = canvasStocks.map((s) => prevBySym.get(s.symbol) ?? 0);
  }, [indexLabel, canvasSectors, canvasStocks, focusSector, selectedSymbol, isPaused]);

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
      stateRef.current.colors = {
        inCol: getVar("--in") || "#38F0C8",
        outCol: getVar("--out") || "#FF6B81",
        ink: getVar("--ink") || "#E4F4F1",
        mute: getVar("--mute") || "#82A7B0",
        panel: getVar("--panel") || "#0C2631",
        hi: getVar("--hi") || "#FFD166",
        dark: !lightMq.matches,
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
    resize();

    const pick = (ev: PointerEvent | MouseEvent) => {
      const r = cv.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      const { sectors: secs, stocks: stks, layout: L } = stateRef.current;

      for (const s of secs) {
        const sy = L.sy[s.name];
        if (sy !== undefined && Math.hypot(x - L.xs, y - sy) < 24) {
          return { sec: s.name };
        }
      }
      if (x > L.xs + 50) {
        let best = -1;
        let bestDist = 18;
        L.stY.forEach((sy, idx) => {
          const d = Math.abs(sy - y);
          if (d < bestDist) {
            bestDist = d;
            best = idx;
          }
        });
        if (best >= 0 && stks[best]) {
          return { sym: stks[best].symbol };
        }
      }
      return null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      cv.style.cursor = pick(ev) ? "pointer" : "default";
    };

    const onClick = (ev: MouseEvent) => {
      const hit = pick(ev);
      if (!hit) return;
      if ("sec" in hit && hit.sec) {
        onToggleSector(hit.sec);
      } else if ("sym" in hit && hit.sym) {
        onToggleStock(hit.sym);
      }
    };

    cv.addEventListener("pointermove", onPointerMove);
    cv.addEventListener("click", onClick);

    let rafId = 0;
    const drawFrame = () => {
      const st = stateRef.current;
      const { layout: L, colors: C, sectors: secs, stocks: stks } = st;
      const W = L.W;
      const H = L.H;

      // Ease values smoothly toward target
      const ease = rm.matches ? 1 : 0.045;
      for (let i = 0; i < st.cur.length; i++) {
        st.cur[i] += (st.tgt[i] - st.cur[i]) * ease;
      }

      if (W > 0 && H > 0 && stks.length > 0 && secs.length > 0) {
        const sm = W < 600;
        L.xi = sm ? 46 : 92;
        L.xs = W * (sm ? 0.45 : 0.48);
        L.xr = W - (sm ? 82 : 136);

        const n = stks.length;
        const top = 34;
        const gap = n > 1 ? (H - top - 52) / (n - 1) : 0;
        L.stY = stks.map((_, i) => (n === 1 ? H / 2 : top + i * gap));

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
            x0: L.xi + (sm ? 30 : 54),
            y0: H / 2,
            x1: L.xs,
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
            x0: L.xs,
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
            al = matchesSel ? 1 : Math.min(al, 0.12);
          }

          const lw = 1 + (e.big ? 12 : 7) * q;
          ctx.globalCompositeOperation = "source-over";
          ctx.globalAlpha = 0.18 * al;
          ctx.strokeStyle = col;
          ctx.lineWidth = lw;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(e.x0, e.y0);
          ctx.bezierCurveTo(e.x0 + dx / 2, e.y0, e.x1 - dx / 2, e.y1, e.x1, e.y1);
          ctx.stroke();

          const pCount = Math.round((e.big ? 18 : 9) * q) + (Math.abs(e.f) > 0.5 ? 1 : 0);
          const pArr = st.particles[e.key] || (st.particles[e.key] = []);
          while (pArr.length < pCount) pArr.push(Math.random());
          pArr.length = pCount;

          ctx.fillStyle = col;
          ctx.globalAlpha = 0.95 * al;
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
            ctx.arc(x, y, 1.3 + lw * 0.16, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = 1;

        // Index Node (left)
        const iw = sm ? 68 : 112;
        const cx = L.xi + (sm ? 8 : 0);
        ctx.fillStyle = C.panel;
        ctx.strokeStyle = C.inCol;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(cx - iw / 2, H / 2 - 30, iw, 60, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = C.ink;
        ctx.textAlign = "center";
        ctx.font = `700 ${sm ? 11 : 13}px "Bricolage Grotesque", system-ui`;
        ctx.fillText(st.indexLabel, cx, H / 2 - 8);

        const net = st.cur.reduce((a, b) => a + b, 0);
        ctx.fillStyle = net >= 0 ? C.inCol : C.outCol;
        ctx.font = `600 ${sm ? 10 : 12}px "Bricolage Grotesque", system-ui`;
        ctx.fillText(fmtFlow(net).replace(" Cr", "Cr"), cx, H / 2 + 10);

        // Sector Nodes (middle)
        secs.forEach((s) => {
          const v = secCurMap.get(s.name) ?? 0;
          const y = L.sy[s.name];
          const on = st.focusSector === s.name;
          ctx.fillStyle = C.panel;
          ctx.strokeStyle = on ? C.hi : v >= 0 ? C.inCol : C.outCol;
          ctx.lineWidth = on ? 3 : 2;
          ctx.beginPath();
          ctx.arc(L.xs, y, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.textAlign = "center";
          ctx.fillStyle = C.ink;
          ctx.font = `600 ${sm ? 11 : 13}px "Bricolage Grotesque", system-ui`;
          ctx.fillText(s.name, L.xs, y - 22);
          ctx.fillStyle = v >= 0 ? C.inCol : C.outCol;
          ctx.fillText(fmtFlow(v), L.xs, y + 22);
        });

        // Stock Nodes (right)
        ctx.textAlign = "left";
        stks.forEach((d, i) => {
          const y = L.stY[i];
          const v = st.cur[i] ?? 0;
          const dim =
            (st.focusSector && d.sector !== st.focusSector) ||
            (selIdx >= 0 && selIdx !== i && d.sector !== stks[selIdx].sector);
          ctx.globalAlpha = dim ? 0.3 : 1;
          ctx.fillStyle = v >= 0 ? C.inCol : C.outCol;
          ctx.beginPath();
          ctx.arc(L.xr, y, selIdx === i ? 6 : 3.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = C.ink;
          ctx.font = `${selIdx === i ? 800 : 600} ${sm ? 10 : 12}px "Bricolage Grotesque", system-ui`;
          ctx.fillText(d.symbol, L.xr + 10, y - (sm ? 0 : 6));
          if (!sm) {
            ctx.fillStyle = C.mute;
            ctx.font = '400 11px "Bricolage Grotesque", system-ui';
            ctx.fillText(fmtFlow(v).replace(" Cr", "Cr"), L.xr + 10, y + 7);
          }
        });
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(drawFrame);
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      lightMq.removeEventListener("change", readColors);
      cv.removeEventListener("pointermove", onPointerMove);
      cv.removeEventListener("click", onClick);
    };
  }, [onToggleSector, onToggleStock]);

  return (
    <div className="field">
      <canvas
        ref={canvasRef}
        aria-label="Animated flow of money from the index to sectors to stocks"
        role="img"
      />
      <div className="hint">
        Tap a sector or stock to follow its current
        {isPaused ? " · Flow paused (market closed)" : ""}
      </div>
    </div>
  );
}
