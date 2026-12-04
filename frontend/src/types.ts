export interface StockFlow {
  symbol: string;
  name: string;
  sector: string;
  price: number;
  prev_close: number;
  day_low: number;
  day_high: number;
  w52_low: number;
  w52_high: number;
  change_pct: number;
  volume: number;
  traded_value_cr: number;
  mfm?: number;
  est_flow_cr: number;
  pressure_pct: number;
  direction: "INFLOW" | "OUTFLOW";
}

export interface SectorFlow {
  name: string;
  stock_count: number;
  net_flow_cr: number;
  avg_change_pct: number;
  direction: "INFLOW" | "OUTFLOW";
}

export interface FlowSnapshot {
  market_status: string;
  source?: string;
  updated_at_ist?: string;
  error?: string;
  breadth: {
    total?: number;
    buy_pressure?: number;
    sell_pressure?: number;
    net_flow_cr?: number;
  };
  top_sectors: SectorFlow[];
  all_sectors?: SectorFlow[];
  stocks: StockFlow[];
}

export interface InstitutionalSummary {
  fii_dii_cash: Array<{
    category?: string;
    buyValue?: string | number;
    sellValue?: string | number;
    netValue?: string | number;
    date?: string;
  }>;
  bulk_deals: Array<Record<string, unknown>>;
  block_deals: Array<Record<string, unknown>>;
  updated_at_ist: string | null;
  most_active_proxy?: unknown;
}
