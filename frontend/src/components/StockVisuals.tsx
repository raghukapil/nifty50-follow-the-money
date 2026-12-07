import React, { useMemo, useState } from "react";
import type {
  AnnualFinancial,
  DealRecord,
  DealsSummary,
  PeerStock,
  QuarterlyResult,
  ScorePillar,
  ShareholdingQuarter,
  SwotSummary,
} from "../types";
import { formatCr, formatPct, formatPrice } from "../utils/format";

function scoreTone(score: number): string {
  if (score >= 70) return "var(--in)";
  if (score >= 48) return "var(--hi)";
  return "var(--out)";
}

export function ScorePillarsVisual({
  potential,
  fundamental,
  technical,
  pillars,
  onSelectPillar,
}: {
  potential: number;
  fundamental: number | null;
  technical: number;
  pillars?: ScorePillar[];
  onSelectPillar?: (tabKey: string) => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const clamped = Math.max(0, Math.min(100, Math.round(potential)));
  const r = 34;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);
  const ringCol = scoreTone(clamped);

  const tabMap: Record<string, string> = {
    valuation: "valuation",
    growth_quality: "growth_quality",
    balance_sheet: "balance_sheet",
    flow_technicals: "flow_technicals",
    governance: "red_flags_catalysts",
  };

  return (
    <div className="visual-score-strip">
      <div className="visual-score-gauge" aria-label={`Overall 3 to 5 year potential score ${clamped} out of 100`}>
        <svg viewBox="0 0 88 88" className="visual-ring-svg">
          <circle cx="44" cy="44" r={r} fill="none" stroke="var(--glass-border)" strokeWidth="8" />
          <circle
            cx="44"
            cy="44"
            r={r}
            fill="none"
            stroke={ringCol}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={offset}
            transform="rotate(-90 44 44)"
          />
          <text x="44" y="42" textAnchor="middle" fontSize="20" fontWeight="800" fill={ringCol}>
            {clamped}
          </text>
          <text x="44" y="56" textAnchor="middle" fontSize="8" fontWeight="700" fill="var(--mute)">
            SCORE / 100
          </text>
        </svg>
        <div className="visual-score-sub">
          <span>Fund <b>{fundamental != null ? Math.round(fundamental) : "—"}</b></span>
          <span>Tech <b>{Math.round(technical)}</b></span>
        </div>
      </div>

      {Boolean(pillars?.length) && (
        <div className="visual-pillars-list" role="group" aria-label="Pillar score breakdown">
          {(pillars ?? []).map((p) => {
            const val = p.score ?? 0;
            const hasVal = p.score != null;
            const col = hasVal ? scoreTone(val) : "var(--mute)";
            const isHot = hoveredKey === p.key;
            return (
              <button
                key={p.key}
                type="button"
                className={`visual-pillar-row ${isHot ? "is-hot" : ""}`}
                onMouseEnter={() => setHoveredKey(p.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => onSelectPillar?.(tabMap[p.key] || "valuation")}
                title={`Jump to ${p.label} tab`}
              >
                <span className="visual-pillar-label">{p.label}</span>
                <span className="visual-pillar-track" aria-hidden="true">
                  <i style={{ width: `${hasVal ? Math.max(4, val) : 0}%`, background: col }} />
                </span>
                <strong className="visual-pillar-num" style={{ color: col }}>
                  {hasVal ? val : "—"}
                </strong>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FinancialTrendChart({
  quarterly = [],
  annual = [],
}: {
  quarterly?: QuarterlyResult[];
  annual?: AnnualFinancial[];
}) {
  const hasQ = quarterly.some((q) => q.income_cr != null || q.profit_cr != null);
  const hasA = annual.some((a) => a.revenue_cr != null || a.net_income_cr != null);
  const [mode, setMode] = useState<"quarterly" | "annual">(hasQ ? "quarterly" : "annual");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!hasQ && !hasA) return null;

  const activeMode = mode === "quarterly" && !hasQ ? "annual" : mode === "annual" && !hasA ? "quarterly" : mode;
  const rows =
    activeMode === "quarterly"
      ? quarterly.map((q) => ({
          label: q.label,
          revenue: q.income_cr,
          profit: q.profit_cr,
          extraLabel: q.eps != null ? `EPS ₹${q.eps.toFixed(1)}` : q.kind || "NSE Filing",
        }))
      : annual.map((a) => ({
          label: a.year,
          revenue: a.revenue_cr,
          profit: a.net_income_cr,
          extraLabel: a.fcf_cr != null ? `FCF ₹${a.fcf_cr.toLocaleString("en-IN")} Cr` : "Annual",
        }));

  const maxRev = Math.max(1, ...rows.map((r) => Math.abs(r.revenue ?? 0)));
  const maxProf = Math.max(1, ...rows.map((r) => Math.abs(r.profit ?? 0)));
  const W = 440;
  const H = 148;
  const padL = 12;
  const padR = 12;
  const padT = 16;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slotW = plotW / Math.max(rows.length, 1);

  const hovered = hoveredIdx != null ? rows[hoveredIdx] : rows[rows.length - 1];
  const hoverMargin =
    hovered && hovered.revenue && hovered.profit != null
      ? ((hovered.profit / hovered.revenue) * 100).toFixed(1)
      : null;

  const profitPts = rows
    .map((r, i) => {
      if (r.profit == null) return null;
      const x = padL + i * slotW + slotW * 0.5;
      const y = padT + plotH - (Math.max(0, r.profit) / maxProf) * (plotH * 0.72) - 4;
      return { x, y, val: r.profit };
    })
    .filter((p): p is { x: number; y: number; val: number } => p !== null);

  return (
    <section className="visual-card" aria-label="Revenue and profit trend chart">
      <div className="visual-card-head">
        <div>
          <h4>Financial Trajectory ({activeMode === "quarterly" ? "Quarterly" : "Annual"})</h4>
          <p className="visual-card-sub">
            {hovered ? (
              <>
                <b>{hovered.label}</b> · Rev{" "}
                <b>{hovered.revenue != null ? `₹${hovered.revenue.toLocaleString("en-IN")} Cr` : "—"}</b> · Profit{" "}
                <b className={(hovered.profit ?? 0) >= 0 ? "up" : "dn"}>
                  {hovered.profit != null ? `₹${hovered.profit.toLocaleString("en-IN")} Cr` : "—"}
                </b>
                {hoverMargin != null ? ` · Margin ${hoverMargin}%` : ""} · {hovered.extraLabel}
              </>
            ) : (
              "Hover bars to inspect period revenue, profit & margin"
            )}
          </p>
        </div>
        {hasQ && hasA && (
          <div className="visual-seg" role="group" aria-label="Financial period granularity">
            <button
              type="button"
              className={activeMode === "quarterly" ? "is-active" : ""}
              onClick={() => {
                setMode("quarterly");
                setHoveredIdx(null);
              }}
            >
              Quarterly
            </button>
            <button
              type="button"
              className={activeMode === "annual" ? "is-active" : ""}
              onClick={() => {
                setMode("annual");
                setHoveredIdx(null);
              }}
            >
              Annual
            </button>
          </div>
        )}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="visual-fin-svg">
        <line x1={padL} x2={W - padR} y1={padT + plotH} y2={padT + plotH} stroke="var(--glass-border)" />
        {rows.map((r, i) => {
          const barW = Math.min(34, slotW * 0.56);
          const x = padL + i * slotW + (slotW - barW) / 2;
          const revH = r.revenue != null ? Math.max(3, (Math.max(0, r.revenue) / maxRev) * (plotH * 0.88)) : 0;
          const isHot = hoveredIdx === i;
          return (
            <g
              key={`${r.label}-${i}`}
              className="visual-bar-group"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <rect
                x={padL + i * slotW}
                y={padT}
                width={slotW}
                height={plotH + padB}
                fill="transparent"
              />
              {r.revenue != null && (
                <rect
                  x={x}
                  y={padT + plotH - revH}
                  width={barW}
                  height={revH}
                  rx="4"
                  fill={isHot ? "var(--hi)" : "color-mix(in srgb, #38bdf8 48%, transparent)"}
                />
              )}
              <text
                x={padL + i * slotW + slotW / 2}
                y={H - 7}
                textAnchor="middle"
                fontSize="9.5"
                fontWeight={isHot ? "700" : "500"}
                fill={isHot ? "var(--ink)" : "var(--mute)"}
              >
                {r.label}
              </text>
            </g>
          );
        })}
        {profitPts.length > 1 && (
          <polyline
            fill="none"
            stroke="var(--in)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={profitPts.map((p) => `${p.x},${p.y}`).join(" ")}
          />
        )}
        {profitPts.map((p, idx) => (
          <circle
            key={`pt-${idx}`}
            cx={p.x}
            cy={p.y}
            r="3.5"
            fill={p.val >= 0 ? "var(--in)" : "var(--out)"}
            stroke="var(--panel)"
            strokeWidth="1.5"
          />
        ))}
      </svg>

      <div className="visual-legend">
        <span><i style={{ background: "color-mix(in srgb, #38bdf8 65%, transparent)" }} /> Revenue / Income (₹ Cr)</span>
        <span><i style={{ background: "var(--in)" }} /> Net Profit (₹ Cr)</span>
      </div>
    </section>
  );
}

export function ShareholdingVisual({
  history = [],
}: {
  history?: ShareholdingQuarter[];
}) {
  const [selectedSlice, setSelectedSlice] = useState<string | null>(null);
  if (!history.length) return null;

  const latest = history[0];
  const prom = latest.promoter_pct ?? 0;
  const fii = latest.fii_pct ?? 0;
  const dii = latest.dii_pct ?? 0;
  const pub = latest.public_pct ?? Math.max(0, Number((100 - prom - fii - dii).toFixed(2)));
  const slices = [
    { key: "promoter", label: "Promoter", pct: prom, color: "#3b82f6" },
    { key: "fii", label: "FII / FPI", pct: fii, color: "#10b981" },
    { key: "dii", label: "DII / MF", pct: dii, color: "#f59e0b" },
    { key: "public", label: "Public & Others", pct: pub, color: "#94a3b8" },
  ].filter((s) => s.pct > 0);

  const total = Math.max(1, slices.reduce((a, b) => a + b.pct, 0));
  const r = 34;
  const circ = 2 * Math.PI * r;
  let acc = 0;

  const activeSlice = slices.find((s) => s.key === selectedSlice) ?? slices[0];

  return (
    <section className="visual-card" aria-label="Shareholding pattern breakdown">
      <div className="visual-card-head">
        <div>
          <h4>Shareholding Breakdown ({latest.period})</h4>
          <p className="visual-card-sub">
            {activeSlice ? (
              <>
                <b>{activeSlice.label}:</b> {activeSlice.pct.toFixed(2)}%
                {latest.pledge_pct != null ? ` · Promoter Pledge: ${latest.pledge_pct.toFixed(2)}%` : ""}
              </>
            ) : (
              "Hover a segment to inspect holding % & quarterly trend"
            )}
          </p>
        </div>
      </div>

      <div className="visual-sh-grid">
        <svg viewBox="0 0 92 92" className="visual-donut-svg">
          {slices.map((s) => {
            const frac = s.pct / total;
            const dash = frac * circ;
            const offset = -acc * circ;
            acc += frac;
            const isHot = selectedSlice === s.key;
            return (
              <circle
                key={s.key}
                cx="46"
                cy="46"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={isHot ? 14 : 11}
                strokeDasharray={`${dash} ${circ - dash}`}
                strokeDashoffset={offset}
                transform="rotate(-90 46 46)"
                style={{ cursor: "pointer", transition: "stroke-width 0.15s ease" }}
                onMouseEnter={() => setSelectedSlice(s.key)}
                onMouseLeave={() => setSelectedSlice(null)}
              />
            );
          })}
          <text x="46" y="44" textAnchor="middle" fontSize="13" fontWeight="800" fill="var(--ink)">
            {activeSlice ? `${activeSlice.pct.toFixed(1)}%` : "100%"}
          </text>
          <text x="46" y="57" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="var(--mute)">
            {activeSlice ? activeSlice.label.split(" ")[0].toUpperCase() : "HOLDING"}
          </text>
        </svg>

        <div className="visual-sh-bars">
          {history.slice(0, 4).map((q, idx) => {
            const qProm = q.promoter_pct ?? 0;
            const qFii = q.fii_pct ?? 0;
            const qDii = q.dii_pct ?? 0;
            const qPub = q.public_pct ?? Math.max(0, 100 - qProm - qFii - qDii);
            return (
              <div key={`${q.period}-${idx}`} className="visual-sh-row">
                <div className="visual-sh-row-head">
                  <span>{q.period}</span>
                  <span>Prom {qProm.toFixed(1)}% · FII {qFii.toFixed(1)}% · DII {qDii.toFixed(1)}%</span>
                </div>
                <div className="visual-sh-stack" title={`${q.period}: Prom ${qProm}%, FII ${qFii}%, DII ${qDii}%, Public ${qPub.toFixed(1)}%`}>
                  <i style={{ width: `${qProm}%`, background: "#3b82f6" }} />
                  <i style={{ width: `${qFii}%`, background: "#10b981" }} />
                  <i style={{ width: `${qDii}%`, background: "#f59e0b" }} />
                  <i style={{ width: `${qPub}%`, background: "#94a3b8" }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function DealsVisualSummary({
  deals,
  summary,
}: {
  deals: DealRecord[];
  summary?: DealsSummary;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const buyCr = summary?.net_buy_cr ?? 0;
  const sellCr = summary?.net_sell_cr ?? 0;
  const maxVal = Math.max(1, buyCr, sellCr);

  const timelineDeals = useMemo(
    () => deals.filter((d) => d.date).slice(0, 24).reverse(),
    [deals],
  );
  const maxBubble = Math.max(1, ...timelineDeals.map((d) => Number(d.value_cr || 0.2)));
  const hovered = hoveredIdx != null ? timelineDeals[hoveredIdx] : null;

  if (!deals.length) return null;

  return (
    <div className="visual-deals-grid">
      <div className="visual-card">
        <h4>Buy vs Sell Deal Pressure (₹ Cr)</h4>
        <div className="visual-diverging-bars">
          <div className="visual-div-row">
            <span>Gross Buy</span>
            <div className="visual-div-track">
              <i className="is-buy" style={{ width: `${(buyCr / maxVal) * 100}%` }} />
            </div>
            <strong className="up">₹{buyCr.toFixed(2)} Cr</strong>
          </div>
          <div className="visual-div-row">
            <span>Gross Sell</span>
            <div className="visual-div-track">
              <i className="is-sell" style={{ width: `${(sellCr / maxVal) * 100}%` }} />
            </div>
            <strong className="dn">₹{sellCr.toFixed(2)} Cr</strong>
          </div>
        </div>
      </div>

      <div className="visual-card">
        <h4>Deal Activity Timeline (Last {timelineDeals.length})</h4>
        <p className="visual-card-sub">
          {hovered ? (
            <>
              <b>{hovered.date}</b> · {hovered.kind} {hovered.side} · {hovered.client}
              {hovered.value_cr != null ? ` · ₹${hovered.value_cr.toFixed(2)} Cr` : ""}
              {hovered.pre_holding_pct != null && hovered.post_holding_pct != null
                ? ` · Holding ${hovered.pre_holding_pct}% → ${hovered.post_holding_pct}%`
                : ""}
            </>
          ) : (
            "Hover a bubble to inspect deal size, client & holding shift"
          )}
        </p>
        <svg viewBox="0 0 360 66" className="visual-timeline-svg">
          <line x1="10" x2="350" y1="34" y2="34" stroke="var(--glass-border)" />
          {timelineDeals.map((d, idx) => {
            const x =
              timelineDeals.length === 1
                ? 180
                : 20 + (idx / (timelineDeals.length - 1)) * 320;
            const r = 4 + 9 * Math.sqrt(Math.max(0.05, Number(d.value_cr || 0.2)) / maxBubble);
            const side = String(d.side || "").toUpperCase();
            const col = side === "BUY" ? "var(--in)" : side === "SELL" ? "var(--out)" : "var(--hi)";
            const y = side === "BUY" ? 24 : side === "SELL" ? 44 : 34;
            const isHot = hoveredIdx === idx;
            return (
              <circle
                key={`${d.date}-${idx}`}
                cx={x}
                cy={y}
                r={isHot ? r + 2 : r}
                fill={col}
                fillOpacity={isHot ? 0.95 : 0.72}
                stroke="var(--panel)"
                strokeWidth="1.4"
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function SectorPeersChart({
  symbol,
  peers = [],
  onSelectSymbol,
}: {
  symbol: string;
  peers?: PeerStock[];
  onSelectSymbol?: (sym: string) => void;
}) {
  if (!peers.length) return null;
  const maxPct = Math.max(1, ...peers.map((p) => Math.abs(p.change_pct ?? 0)));

  return (
    <section className="visual-card" aria-label="Sector peers performance">
      <div className="visual-card-head">
        <div>
          <h4>Sector Peers Comparison</h4>
          <p className="visual-card-sub">Click any peer to switch popup directly from {symbol}</p>
        </div>
      </div>
      <div className="visual-peers-list">
        {peers.map((peer) => {
          const chg = peer.change_pct ?? 0;
          const flow = peer.est_flow_cr ?? 0;
          const widthPct = Math.min(100, (Math.abs(chg) / maxPct) * 100);
          return (
            <button
              key={peer.symbol}
              type="button"
              className="visual-peer-row"
              onClick={() => onSelectSymbol?.(peer.symbol)}
              title={`Open ${peer.symbol} (${peer.name})`}
            >
              <span className="visual-peer-sym">
                <strong>{peer.symbol}</strong>
                <small>{peer.price != null ? formatPrice(peer.price) : "—"}</small>
              </span>
              <span className="visual-peer-bar-wrap">
                <i
                  className={chg >= 0 ? "is-up" : "is-dn"}
                  style={{ width: `${Math.max(4, widthPct)}%` }}
                />
              </span>
              <span className="visual-peer-nums">
                <strong className={chg >= 0 ? "up" : "dn"}>{formatPct(chg)}</strong>
                <small className={flow >= 0 ? "up" : "dn"}>{formatCr(flow)}</small>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function SwotMatrix({ swot }: { swot?: SwotSummary }) {
  if (!swot) return null;
  const quadrants = [
    { key: "strengths", title: "Strengths", items: swot.strengths, tone: "is-s" },
    { key: "weaknesses", title: "Weaknesses", items: swot.weaknesses, tone: "is-w" },
    { key: "opportunities", title: "Opportunities", items: swot.opportunities, tone: "is-o" },
    { key: "threats", title: "Threats", items: swot.threats, tone: "is-t" },
  ] as const;

  return (
    <section className="visual-swot-grid" aria-label="Automated SWOT summary">
      {quadrants.map((q) => (
        <article key={q.key} className={`visual-swot-card ${q.tone}`}>
          <h5>{q.title}</h5>
          <ul>
            {q.items.slice(0, 4).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
