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

export interface SmcZone {
  dir: number;
  time: number;
  lo: number;
  hi: number;
  tested?: boolean;
  status?: string;
  dist_pct: number;
}

export interface SmcStructureEvent {
  time: number;
  type: "BOS" | "CHoCH" | string;
  dir: "bull" | "bear" | string;
  level: number;
}

export interface SmcSnapshot {
  order_blocks: SmcZone[];
  fvgs: SmcZone[];
  structure_events: SmcStructureEvent[];
  last_structure: SmcStructureEvent | null;
  liquidity: {
    pdh: number | null;
    pdl: number | null;
    or_hi: number | null;
    or_lo: number | null;
    swept: string[];
  };
  vwap_series: MovingAveragePoint[];
  vwap_latest: number | null;
  buyers_pct: number | null;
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
  smc?: SmcSnapshot | null;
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

export interface DealRecord {
  kind: "BULK" | "BLOCK" | "INSIDER" | "SAST" | string;
  symbol: string;
  date: string;
  client: string;
  clientName?: string;
  role?: string;
  side: "BUY" | "SELL" | "PLEDGE" | "OTHER" | string;
  buySell?: string;
  quantity?: number | null;
  price?: number | null;
  value_cr?: number | null;
  pct_equity?: number | null;
  pre_holding_pct?: number | null;
  post_holding_pct?: number | null;
  intim_date?: string | null;
  sec_type?: string | null;
  filing_url?: string | null;
  source?: string;
  [key: string]: unknown;
}

export interface QuarterlyResult {
  date: string;
  label: string;
  kind?: string;
  income_cr: number | null;
  pbt_cr: number | null;
  profit_cr: number | null;
  eps: number | null;
}

export interface AnnualFinancial {
  year: string;
  date: string;
  revenue_cr: number | null;
  net_income_cr: number | null;
  op_income_cr: number | null;
  fcf_cr: number | null;
}

export interface ShareholdingQuarter {
  period: string;
  promoter_pct?: number;
  pledge_pct?: number;
  fii_pct?: number;
  dii_pct?: number;
  public_pct?: number;
}

export interface CorporateAnnouncement {
  date: string;
  subject: string;
  detail?: string;
  category: string;
  attachment?: string;
}

export interface PeerStock {
  symbol: string;
  name: string;
  price: number | null;
  change_pct: number | null;
  est_flow_cr: number | null;
  direction?: string | null;
}

export interface ScorePillar {
  key: string;
  label: string;
  score: number | null;
}

export interface SwotSummary {
  strengths: string[];
  weaknesses: string[];
  opportunities: string[];
  threats: string[];
}

export interface DealsSummary {
  total_count: number;
  bulk_count: number;
  block_count: number;
  insider_count: number;
  sast_count: number;
  net_buy_cr: number;
  net_sell_cr: number;
  net_value_cr: number;
  /** Matched buy/sell pairs flagged as inter-fund transfers (excluded from the net sums above). */
  transfer_count?: number;
  transfer_value_cr?: number;
  latest_deal_date: string | null;
  promoter_activity: "NET_ACCUMULATION" | "NET_DISPOSAL" | "NONE" | string;
}

export interface SwingSetupState {
  state: "FORMING" | "SIGNAL" | "OPEN" | "NONE";
  close: number;
  atr_pct: number | null;
  rs63: number | null;
  from_high: number | null;
  trend: boolean;
  tight: boolean;
  near_high: boolean;
  mkt_up: boolean;
  // False when the market-filter value is not backed by real Nifty
  // candles (Nifty history unavailable) — the pill must show "unknown",
  // not default to ON. Absent on older payloads; treat as known.
  mkt_up_known?: boolean;
  trigger?: number;
  stop?: number;
  target?: number;
  p_in?: number;
  risk_pct?: number;
  dist_pct?: number;
  vol_need?: number | null;
}

export interface SwingTrade {
  side: number;
  t_in: number;
  p_in: number;
  stop: number;
  target: number | null;
  t_out?: number;
  p_out?: number;
  R?: number;
  pct?: number;
  days?: number;
  status: "CLOSED" | "OPEN" | "SIGNAL";
  mkt_up: boolean;
  rs63: number | null;
}

export interface SwingTradesData {
  sym: string;
  tf: string;
  strat: string;
  exit: string;
  exit_name: string;
  candidate: boolean;
  cost_pct: number;
  state: SwingSetupState | null;
  trades: SwingTrade[];
  days_held: number[];
  summary: {
    n: number;
    win: number | null;
    avgR: number | null;
    totR: number;
    pct: number;
  };
  strategies: string[];
  exits: Record<string, string>;
  note?: string;
}

export interface SwingSuggestion {
  symbol: string;
  name: string;
  sector: string | null;
  status: "OPEN" | "SETUP READY";
  entry: number;
  stop: number;
  target: number;
  trigger: number | null;
  current_price: number | null;
  live_price: boolean;
  dist_pct: number | null;
  live_rr: number | null;
  below_stop: boolean;
  rs63: number | null;
  atr_pct: number | null;
  win_rate: number | null;
  trades: number;
  opened_on: string | null;
}

export interface SwingSuggestionsResponse {
  index: string;
  strategy: string;
  exit: string;
  as_of_ist: string;
  regime: {
    close: number | null;
    dma200: number | null;
    above: boolean | null;
    as_of: string | null;
  };
  suggestions: SwingSuggestion[];
  total_checked: number;
  no_setup_count: number;
  missing_data: string[];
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
  score_pillars?: ScorePillar[];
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
    position_size: {
      capital: number;
      risk_pct: number;
      risk_budget: number;
      entry: number;
      stop: number;
      risk_per_share: number;
      qty: number;
      position_value: number;
      capital_at_risk: number;
      cash_remaining: number;
      warning: string | null;
    } | null;
    position_size_entry_label: string;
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
    delivery_qty?: number | null;
    traded_qty?: number | null;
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
  insider_deals?: DealRecord[];
  sast_deals?: DealRecord[];
  deals_summary?: DealsSummary;
  quarterly_results?: QuarterlyResult[];
  annual_financials?: AnnualFinancial[];
  shareholding_history?: ShareholdingQuarter[];
  corporate_announcements?: CorporateAnnouncement[];
  peers?: PeerStock[];
  swot?: SwotSummary;
  updated_at_ist: string | null;
}
