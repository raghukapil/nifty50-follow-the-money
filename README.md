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

## Data notes

- For live NSE snapshots, the index percentage uses NSE's reported `pChange`. When Yahoo Finance is the fallback, the percentage is calculated from that provider's price and previous close. The app displays the source and the percentage method beside the index quote so comparisons use the same source and timeframe.
- Historical range percentages use the first daily close returned for the selected Yahoo Finance range as the baseline.
- Stock and sector “pressure” is an estimate based on traded value and the close's position inside the high–low range. It is not exchange-reported net buying or selling.
- Stock popups show an in-app candlestick chart using TradingView Lightweight Charts with 5-minute Yahoo Finance candles. The chart source is labeled separately from the app's live quote source.

## Configuration

The backend defaults to local Vite origins. For a different frontend origin, set `CORS_ALLOWED_ORIGINS` to a comma-separated allowlist, for example `https://your-dashboard.example`.

To protect manual FII/DII edits when the backend is reachable by other people, set `FII_DII_WRITE_TOKEN` on the backend. Enter that token in the **Admin token** field in the log form. The token is kept in page memory and sent only with write requests. Set `FII_DII_HISTORY_PATH` to a writable persistent location when deploying the backend.
