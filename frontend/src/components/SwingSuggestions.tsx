import type { SwingSuggestionsResponse } from "../types";
import { formatPrice } from "../utils/format";

type LoadStatus = "idle" | "loading" | "ready" | "error";

interface Props {
  data: SwingSuggestionsResponse | null;
  status: LoadStatus;
  error: string | null;
  onOpenStock: (symbol: string) => void;
  onRefresh: () => void;
}

/**
 * Home-page "Swing Suggestions" list: every stock in the selected index
 * with an actionable swing setup on the default VCP strategy, ranked
 * SETUP READY first then OPEN, each group by live risk:reward at the
 * current price (highest first). Live R:R is measured from the current
 * price, so a trade that has run far past its entry honestly shows a
 * poor ratio instead of the 1:3 the setup promised at entry.
 */
export default function SwingSuggestions({ data, status, error, onOpenStock, onRefresh }: Props) {
  const rows = data?.suggestions ?? [];
  const regime = data?.regime;
  return (
    <section className="glass-panel card-pad col-12" id="swing-suggestions">
      <div className="card-head">
        <div className="card-title-group">
          <h2>Swing Suggestions</h2>
          <p>
            {data
              ? `${data.strategy} · ${rows.length} of ${data.total_checked} stocks have a suggestion · ${data.no_setup_count} have no setup right now`
              : "VCP tightening break · entry, stop & target with live risk:reward"}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {data && (
            <span className="chip">
              Updated {new Date(data.as_of_ist).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          <button
            type="button"
            className="glass-btn"
            style={{ padding: "6px 12px", fontSize: 12.5 }}
            onClick={onRefresh}
            disabled={status === "loading"}
          >
            {status === "loading" ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {data && regime && (
        <div className="sugg-regime">
          {regime.above === null ? (
            <span style={{ color: "var(--mute)" }}>
              Nifty regime unknown — no Nifty 200-DMA data right now, so the market filter cannot be confirmed.
            </span>
          ) : (
            <span className={regime.above ? "delta-pos" : "delta-neg"}>
              Nifty {regime.close != null ? formatPrice(regime.close) : "—"} · 200-DMA{" "}
              {regime.dma200 != null ? formatPrice(regime.dma200) : "—"} ·{" "}
              {regime.above
                ? "above 200-DMA — market filter ON"
                : "below 200-DMA — market filter OFF, long setups need extra care"}
              {regime.as_of ? ` (as of ${regime.as_of})` : ""}
            </span>
          )}
        </div>
      )}

      <p className="sugg-caption">
        SETUP READY first, then OPEN — each by live risk:reward at the current price, highest first.
        Live R:R below 1:1 is flagged as poor: the setup&apos;s 1:3 was priced at its original entry,
        not at today&apos;s price. Click a row to inspect the stock.
      </p>

      {status === "loading" && !data ? (
        <p className="research-empty-note">Computing swing setups across the index… (first load fetches 5 years of daily prices per stock)</p>
      ) : status === "error" ? (
        <p className="research-empty-note">
          Could not load swing suggestions{error ? `: ${error}` : "."}{" "}
          <button type="button" className="glass-btn" style={{ padding: "4px 10px", fontSize: 12 }} onClick={onRefresh}>
            Try again
          </button>
        </p>
      ) : rows.length === 0 ? (
        <p className="research-empty-note">No swing suggestions right now — no stock in this index has an open trade or a ready setup on the default strategy.</p>
      ) : (
        <div className="sugg-table" role="table" aria-label="Swing suggestions">
          <div className="sugg-row sugg-head" role="row">
            <span role="columnheader">Stock</span>
            <span role="columnheader">Status</span>
            <span role="columnheader">Entry</span>
            <span role="columnheader">Stop</span>
            <span role="columnheader">Target</span>
            <span role="columnheader">Current</span>
            <span role="columnheader">Live R:R</span>
            <span role="columnheader">RS63 · ATR%</span>
            <span role="columnheader">Win rate</span>
          </div>
          {rows.map((row) => {
            const poor = row.live_rr != null && row.live_rr < 1;
            return (
              <button
                key={row.symbol}
                type="button"
                className="sugg-row sugg-item"
                onClick={() => onOpenStock(row.symbol)}
                aria-label={`${row.symbol} ${row.status} swing suggestion`}
              >
                <span className="sugg-stock">
                  <b>{row.symbol}</b>
                  <i>{row.name}</i>
                </span>
                <span>
                  <span className={`sugg-badge ${row.status === "OPEN" ? "is-open" : "is-ready"}`}>
                    {row.status}
                  </span>
                  {row.status === "OPEN" && row.opened_on && (
                    <i className="sugg-sub">since {row.opened_on}</i>
                  )}
                  {row.status === "SETUP READY" && row.dist_pct != null && (
                    <i className="sugg-sub">{row.dist_pct.toFixed(2)}% away</i>
                  )}
                </span>
                <span className="sugg-num">
                  <span className="key-mark">
                    {row.status === "SETUP READY" ? `above ${formatPrice(row.entry)}` : formatPrice(row.entry)}
                  </span>
                </span>
                <span className="sugg-num">
                  <span className="key-mark">{formatPrice(row.stop)}</span>
                </span>
                <span className="sugg-num">
                  <span className="key-mark">{formatPrice(row.target)}</span>
                </span>
                <span className="sugg-num">
                  <span className="key-mark">
                    {row.current_price != null ? formatPrice(row.current_price) : "—"}
                  </span>
                  {!row.live_price && <i className="sugg-sub"> last close</i>}
                </span>
                <span className={`sugg-num ${poor ? "sugg-poor" : ""}`}>
                  <span className="key-mark">
                    {row.live_rr != null ? `${row.live_rr.toFixed(2)}:1` : "—"}
                  </span>
                  {poor && <i className="sugg-sub"> poor</i>}
                  {row.below_stop && <i className="sugg-sub"> below stop</i>}
                </span>
                <span className="sugg-num">
                  {row.rs63 != null ? `${row.rs63 >= 0 ? "+" : ""}${row.rs63.toFixed(1)}%` : "—"}
                  {" · "}
                  {row.atr_pct != null ? `${row.atr_pct.toFixed(2)}%` : "—"}
                </span>
                <span className="sugg-num">
                  {row.win_rate != null ? `${row.win_rate.toFixed(1)}%` : "—"}
                  <i className="sugg-sub"> ({row.trades} trades)</i>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
