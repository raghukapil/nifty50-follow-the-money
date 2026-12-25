# Nifty 50 Follow the Money + FII/DII Tracker

## Quick Start (Local)

### 1. Start the FastAPI Live Backend (NSE + Yahoo Finance Fallback)
```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

Endpoints exposed:
- `WS  ws://localhost:8000/ws/flow` — Live Nifty 50 index, sector & stock flow stream
- `GET http://localhost:8000/api/snapshot` — Latest Nifty 50 JSON snapshot
- `GET http://localhost:8000/api/institutional/summary` — NSE EOD FII/DII cash & Nifty 50 Bulk/Block Deals

### 2. Run the React Frontend (or open `preview-standalone.html`)
```bash
cd frontend
npm install
npm run dev
```
Or open `preview-standalone.html` directly in your browser and use **Import JSON** to paste any output from `GET /api/snapshot`.

## Methodology

See [METHODOLOGY.md](METHODOLOGY.md) for the full documented approach:
the money-flow proxy formula, the 0–100 score pillars and weights,
INVEST / HOLD / SELL verdict thresholds, fair-value rules, swing setups
and exits, the cost model, and the backtest — including its limits.

```bash
cd backend
python backtest.py --symbols RELIANCE TCS INFY   # or: --index NIFTY50
```

**Not investment advice.** This is a screening and research tool. The
flow numbers are estimates, not exchange-reported net buying or selling,
and the scores and verdicts have not been validated as predictors of
future returns.

## Data notes

- Day-change percentages are derived from the displayed price /
  previous-close pair, so the rupee change and the percentage can never
  disagree in sign. The provider's `pChange` is used only when no usable
  previous close is supplied. The app displays the quote source beside
  the index quote so comparisons use the same source and timeframe.
- Historical range percentages use the first daily close returned for the selected Yahoo Finance range as the baseline.
- Stock and sector “pressure” is an estimate based on traded value and the close's position inside the high–low range. It is not exchange-reported net buying or selling.
- Stock popups show an in-app candlestick chart using TradingView Lightweight Charts with 5-minute Yahoo Finance candles. The chart source is labeled separately from the app's live quote source.

## Configuration

The backend defaults to local Vite origins. For a different frontend origin, set `CORS_ALLOWED_ORIGINS` to a comma-separated allowlist, for example `https://your-dashboard.example`.

To protect manual FII/DII edits when the backend is reachable by other people, set `FII_DII_WRITE_TOKEN` on the backend. Enter that token in the **Admin token** field in the log form. The token is kept in page memory and sent only with write requests. Set `FII_DII_HISTORY_PATH` to a writable persistent location when deploying the backend.
