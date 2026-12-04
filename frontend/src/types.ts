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

export type IndexKey = string;

export interface IndexMeta {
  key: IndexKey;
  label: string;
}

export interface IndexQuote {
  symbol: string;
  price: number;
  prev_close: number;
  change: number;
  change_pct: number;
}

export interface FlowSnapshot {
  market_status: string;
  source?: string;
  updated_at_ist?: string;
  error?: string;
  index?: IndexQuote | null;
  breadth: {
    total?: number;
    buy_pressure?: number;
    sell_pressure?: number;
    net_flow_cr?: number;
  };
  top_sectors: SectorFlow[];
  all_sectors?: SectorFlow[];
  stocks: StockFlow[];
  available_indices?: IndexMeta[];
  indices?: Record<string, FlowSnapshot>;
}

export interface FiiDiiDailyRecord {
  date: string;
  fii_buy: number;
  fii_sell: number;
  fii_net: number;
  dii_buy: number;
  dii_sell: number;
  dii_net: number;
  total_buy: number;
  total_sell: number;
  total_net: number;
  source?: string;
}

export interface FiiDiiTotals {
  days: number;
  fii_buy: number;
  fii_sell: number;
  fii_net: number;
  dii_buy: number;
  dii_sell: number;
  dii_net: number;
  total_buy: number;
  total_sell: number;
  total_net: number;
}

export interface InstitutionalSummary {
  fii_dii_cash: Array<{
    category?: string;
    buyValue?: string | number;
    sellValue?: string | number;
    netValue?: string | number;
    date?: string;
  }>;
  history?: FiiDiiDailyRecord[];
  totals?: FiiDiiTotals;
  bulk_deals: Array<Record<string, unknown>>;
  block_deals: Array<Record<string, unknown>>;
  updated_at_ist: string | null;
  error?: string | null;
}
