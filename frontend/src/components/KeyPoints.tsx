import type { SwingSuggestion, SwingSuggestionsResponse } from "../types";
import { formatCr, formatPrice } from "../utils/format";

type Tone = "kp-up" | "kp-warn" | "kp-act";

interface Tile {
  tone: Tone;
  label: string;
  text: string;
}

interface Props {
  netFlow: number;
  buyCount: number;
  sellCount: number;
  regime: SwingSuggestionsResponse["regime"] | null;
  topSuggestion: SwingSuggestion | null;
  fiiNet: number | null;
  diiNet: number | null;
  instDays: number;
}

/**
 * Key points panel: the three things worth knowing before digging into the
 * detail. Plain language, at most three tiles, built only from data the app
 * already has — no new signals.
 */
export default function KeyPoints({
  netFlow,
  buyCount,
  sellCount,
  regime,
  topSuggestion,
  fiiNet,
  diiNet,
  instDays,
}: Props) {
  const tiles: Tile[] = [];

  if (regime?.above === true) {
    tiles.push({
      tone: "kp-up",
      label: "Trend is up",
      text:
        regime.close != null && regime.dma200 != null
          ? `Nifty ${formatPrice(regime.close)} is above its 200-day average (${formatPrice(regime.dma200)}).`
          : "Nifty is above its 200-day average.",
    });
  } else if (regime?.above === false) {
    tiles.push({
      tone: "kp-warn",
      label: "Trend is weak",
      text:
        regime.close != null && regime.dma200 != null
          ? `Nifty ${formatPrice(regime.close)} is below its 200-day average (${formatPrice(regime.dma200)}) — long setups need extra care.`
          : "Nifty is below its 200-day average — long setups need extra care.",
    });
  } else {
    tiles.push({
      tone: "kp-warn",
      label: "Trend unclear",
      text: "No Nifty 200-day average data right now, so the market filter cannot be confirmed.",
    });
  }

  tiles.push({
    tone: netFlow >= 0 ? "kp-up" : "kp-warn",
    label: netFlow >= 0 ? "Money flowing in" : "Money flowing out",
    text: `Net ${formatCr(netFlow)} today — ${buyCount} stocks show inflow, ${sellCount} show outflow.`,
  });

  if (topSuggestion) {
    const s = topSuggestion;
    if (s.status === "SETUP READY") {
      tiles.push({
        tone: "kp-act",
        label: "Watch next",
        text: `${s.symbol} — buy above ${formatPrice(s.entry)}${s.dist_pct != null ? ` (${s.dist_pct.toFixed(2)}% away)` : ""}, stop ${formatPrice(s.stop)}, target ${formatPrice(s.target)}.`,
      });
    } else {
      tiles.push({
        tone: "kp-act",
        label: "Top idea",
        text: `${s.symbol} is open${s.opened_on ? ` since ${s.opened_on}` : ""} — entry ${formatPrice(s.entry)}, live reward ${s.live_rr != null ? `${s.live_rr.toFixed(2)}:1` : "—"} at ${s.current_price != null ? formatPrice(s.current_price) : "—"}.`,
      });
    }
  } else if (fiiNet !== null || diiNet !== null) {
    tiles.push({
      tone: "kp-act",
      label: "Institutions",
      text: `FII ${formatCr(fiiNet ?? 0)} · DII ${formatCr(diiNet ?? 0)} over ${instDays} ${instDays === 1 ? "session" : "sessions"}.`,
    });
  }

  return (
    <section className="keypoints" aria-label="Key points">
      <h2>Key points</h2>
      <p className="keypoints-sub">The three things worth knowing before you dig into the detail.</p>
      <div className="kp-grid">
        {tiles.map((tile) => (
          <div key={tile.label} className={`kp-tile ${tile.tone}`}>
            <strong>{tile.label}</strong>
            <p>{tile.text}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
