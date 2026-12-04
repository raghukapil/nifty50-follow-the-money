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
