# Nifty 50 Follow the Money + FII/DII Tracker

## Quick Start (Local)

### 1. Start the FastAPI Live Backend (NSE + INDmoney MCP)
```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
# Optional: enable live 5-level depth, intraday candles & Most Active proxy via INDmoney MCP
export INDMCP_TOKEN="your_indmoney_mcp_oauth_token"
uvicorn main:app --reload --port 8000
```

Endpoints exposed:
- `WS  ws://localhost:8000/ws/flow` — Live 4-second Nifty 50 flow & sector stream
- `GET http://localhost:8000/api/snapshot` — Latest Nifty 50 JSON snapshot
- `GET http://localhost:8000/api/institutional/summary` — NSE EOD FII/DII cash, Nifty 50 Bulk/Block Deals, and INDmoney MCP Most Active proxy
- `GET http://localhost:8000/api/stock/{symbol}/detail` — Live 5-level depth + 5m intraday OHLC candles via INDmoney MCP

### 2. Run the React Frontend (or open `preview-standalone.html`)
```bash
cd frontend
npm install
npm run dev
```
Or open `preview-standalone.html` directly in your browser and use **Import JSON** to paste any output from `GET /api/snapshot`.
