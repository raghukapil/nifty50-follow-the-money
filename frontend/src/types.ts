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
  change_pct_source?: string;
}

export interface FlowSnapshot {
  market_status: string;
  source?: string;
  range?: string;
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

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MovingAveragePoint {
  time: number;
  value: number;
}

export interface SupportZone {
  label: string;
  low: number;
  high: number;
  strength: number;
}

export interface ResistanceZone {
  label: string;
  low: number;
  high: number;
  strength: number;
}

export interface TechnicalSummary {
  atr14: number | null;
  atr_pct: number | null;
  rsi14: number | null;
  rsi_divergence: "BULLISH" | "BEARISH" | "NONE" | string | null;
  rvol: number | null;
  avg_vol_20: number | null;
  up_down_vol_20: number | null;
  cmf20: number | null;
  ma20: number | null;
  ma50: number | null;
  ma200: number | null;
  ma_alignment: "BULLISH_STACK" | "PULLBACK_UPTREND" | "BEARISH_STACK" | "MIXED" | string | null;
  slope_200_pct: number | null;
  ma_spread_pct: number | null;
  cross_state: "GOLDEN_CROSS" | "DEATH_CROSS" | "NEUTRAL" | string | null;
  sessions_since_cross: number | null;
  dist_200_pct: number | null;
  rs_60d: number | null;
  rs_20d: number | null;
  drawdown_52w_pct: number | null;
  range_pos_52w_pct: number | null;
  risk_reward: number | null;
}

export interface StockChartData {
  symbol: string;
  interval: string;
  chart_range?: string;
  effective_range?: string;
  source: string;
  candles: ChartCandle[];
  daily_candles: ChartCandle[];
  moving_averages: {
    ma20: MovingAveragePoint[];
    ma50: MovingAveragePoint[];
    ma200: MovingAveragePoint[];
    latest: {
      ma20: number | null;
      ma50: number | null;
      ma200: number | null;
    };
  };
  support_zones: SupportZone[];
  resistance_zones?: ResistanceZone[];
  technical_summary?: TechnicalSummary | null;
}

export type AdvisorVerdict =
  | "INVEST"
  | "HOLD & AVERAGE"
  | "HOLD — WAIT FOR S1"
  | "HOLD — DO NOT ADD"
  | "SELL / EXIT";

export type AdvisorSignal = "INVEST" | "HOLD" | "SELL" | "NEUTRAL";
export type DataProvenance = "LIVE" | "DERIVED" | "FETCH" | "FILING";

export interface AdvisorMetricRow {
  key: string;
  label: string;
  value: string;
  benchmark: string;
  signal: AdvisorSignal;
  source: DataProvenance;
  note?: string | null;
}

export interface AveragingGate {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface StockAnalysisData {
  symbol: string;
  sector: string;
  sector_mode: "BANK_FINANCIALS" | "NON_FINANCIAL";
  verdict: AdvisorVerdict;
  verdict_subtitle: string;
  thesis: string;
  override_alert: string | null;
  scores: {
    potential: number;
    fundamental: number | null;
    technical: number;
    fundamental_coverage_pct: number;
  };
  valuation_summary: {
    fair_value: number | null;
    bear_value: number | null;
    bull_value: number | null;
    upside_pct: number | null;
    margin_of_safety_pct: number | null;
    risk_rating: "LOW" | "LOW-MOD" | "MODERATE" | "HIGH";
    beta: number | null;
    days_to_earnings: number | null;
    next_earnings_date: string | null;
  };
  playbook: {
    entry_zone: string;
    breakout_trigger: string;
    target_r1: number | null;
    target_fair_value: number | null;
    risk_reward: number | null;
    tranche_plan: string;
    portfolio_cap: string;
    averaging: {
      eligible: boolean;
      passed_count: number;
      total_count: number;
      status_label: string;
      gates: AveragingGate[];
    };
    hard_stop: number | null;
    hard_stop_rule: string;
    regime_stop: number | null;
    regime_stop_rule: string;
    trailing_trim_price: number | null;
    trailing_trim_rule: string;
  };
  levels: {
    rvol: number | null;
    delivery_pct: number | null;
    delivery_20d_pct: number | null;
    atr14: number | null;
    atr_pct: number | null;
    rsi14: number | null;
    rsi_divergence: string | null;
    cmf20: number | null;
    ma_alignment: string | null;
    cross_state: string | null;
    ma_spread_pct: number | null;
    slope_200_pct: number | null;
    dist_200_pct: number | null;
    rs_60d: number | null;
    rs_20d: number | null;
    drawdown_52w_pct: number | null;
    range_pos_52w_pct: number | null;
  };
  tabs: {
    valuation: AdvisorMetricRow[];
    growth_quality: AdvisorMetricRow[];
    balance_sheet: AdvisorMetricRow[];
    flow_technicals: AdvisorMetricRow[];
    red_flags_catalysts: AdvisorMetricRow[];
  };
  red_flag_count: number;
  bulk_deals: Array<Record<string, unknown>>;
  block_deals: Array<Record<string, unknown>>;
  updated_at_ist: string | null;
}
