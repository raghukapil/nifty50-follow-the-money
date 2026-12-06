import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { ChartCandle, MovingAveragePoint, StockChartData } from "../types";
import { formatPct, formatPrice } from "../utils/format";
import { SupportZonesPrimitive, type SupportZoneTheme } from "./supportZonesPrimitive";

export type ChartTimeframe = "1y" | "6m" | "3m" | "1w";
export type ChartBarInterval = "1m" | "5m" | "15m" | "1h" | "1d";

interface OverlayVisibility {
  ma20: boolean;
  ma50: boolean;
  ma200: boolean;
  support: boolean;
  resistance: boolean;
  levels: boolean;
  events: boolean;
}

interface StockPriceChartProps {
  symbol: string;
  timeframe: ChartTimeframe;
  barInterval: ChartBarInterval;
  onTimeframeChange: (timeframe: ChartTimeframe) => void;
  onResetToDaily?: () => void;
  onChartDataLoaded?: (data: StockChartData | null) => void;
  fairValue?: number | null;
  hardStop?: number | null;
  bulkDeals?: Array<Record<string, unknown>>;
  blockDeals?: Array<Record<string, unknown>>;
  nextEarningsDate?: string | null;
  daysToEarnings?: number | null;
}

interface ChartRefs {
  chart: IChartApi | null;
  ma20Series: ISeriesApi<"Line"> | null;
  ma50Series: ISeriesApi<"Line"> | null;
  ma200Series: ISeriesApi<"Line"> | null;
  candleSeries: ISeriesApi<"Candlestick"> | null;
  volumeSeries: ISeriesApi<"Histogram"> | null;
  supportPrimitive: SupportZonesPrimitive | null;
  resistancePrimitive: SupportZonesPrimitive | null;
  intradayMaLines: IPriceLine[];
  levelLines: IPriceLine[];
}

const API_BASE = (import.meta.env.VITE_API_BASE || "http://localhost:8000").replace(/\/+$/, "");

const IST_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const MONTH_INDEX: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

function parseDealDateIso(deal: Record<string, unknown>): string | null {
  const raw = deal.date ?? deal.tradeDate ?? deal.trade_date;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const dmyText = /^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{4})$/.exec(trimmed);
  if (dmyText) {
    const mon = MONTH_INDEX[dmyText[2].slice(0, 3).toLowerCase()];
    if (mon) return `${dmyText[3]}-${mon}-${dmyText[1].padStart(2, "0")}`;
  }

  const dmyNum = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (dmyNum) {
    return `${dmyNum[3]}-${dmyNum[2].padStart(2, "0")}-${dmyNum[1].padStart(2, "0")}`;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return IST_DATE_FMT.format(parsed);
}

function dealSide(deal: Record<string, unknown>): "BUY" | "SELL" {
  const raw = String(deal.buySell ?? deal.buy_sell ?? deal.transactionType ?? deal.side ?? "").toUpperCase();
  return raw.includes("SELL") ? "SELL" : "BUY";
}

function candleDateIso(unixSeconds: number): string {
  return IST_DATE_FMT.format(new Date(unixSeconds * 1000));
}

function sanitizeCandles(candles: ChartCandle[]): ChartCandle[] {
  const byTime = new Map<number, ChartCandle>();
  for (const c of candles) {
    if (
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    byTime.set(c.time, {
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: Number.isFinite(c.volume) ? c.volume : 0,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function sanitizeMaPoints(points: MovingAveragePoint[] | undefined, startTime: number): Array<{ time: UTCTimestamp; value: number }> {
  if (!points?.length) return [];
  const byTime = new Map<number, number>();
  for (const pt of points) {
    if (!Number.isFinite(pt.time) || !Number.isFinite(pt.value) || pt.time < startTime) continue;
    byTime.set(pt.time, pt.value);
  }
  return Array.from(byTime.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
}

const IST_HUD_DATE_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const IST_HUD_INTRADAY_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatHudTimestamp(unixSeconds: number, isIntraday: boolean): string {
  const date = new Date(unixSeconds * 1000);
  return isIntraday ? IST_HUD_INTRADAY_FMT.format(date) : IST_HUD_DATE_FMT.format(date);
}

function formatCompactVolume(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return "0";
  if (vol >= 1e9) return `${(vol / 1e9).toFixed(2)}B`;
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(2)}M`;
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(1)}K`;
  return Math.round(vol).toLocaleString("en-IN");
}

function withAlpha(color: string, alpha: number): string {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    const full =
      hex.length === 3
        ? hex
            .split("")
            .map((ch) => ch + ch)
            .join("")
        : hex.slice(0, 6);
    if (full.length === 6) {
      const r = Number.parseInt(full.slice(0, 2), 16);
      const g = Number.parseInt(full.slice(2, 4), 16);
      const b = Number.parseInt(full.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(trimmed);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  }
  return trimmed;
}

function isLightThemeActive(): boolean {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light") return true;
  if (explicit === "dark") return false;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ?? false;
}

function getChartPalette() {
  const styles = getComputedStyle(document.documentElement);
  const isLight = isLightThemeActive();
  const panel = styles.getPropertyValue("--panel").trim() || (isLight ? "#ffffff" : "#0c2631");
  const ink = styles.getPropertyValue("--ink").trim() || (isLight ? "#082631" : "#e4f4f1");
  const line = styles.getPropertyValue("--line").trim() || (isLight ? "#c2dad6" : "#1a4553");
  const up = styles.getPropertyValue("--in").trim() || (isLight ? "#067f6b" : "#38f0c8");
  const down = styles.getPropertyValue("--out").trim() || (isLight ? "#d03452" : "#ff6b81");
  const hi = styles.getPropertyValue("--hi").trim() || (isLight ? "#a86f00" : "#ffd166");

  const gridLine = isLight ? "rgba(8, 38, 49, 0.065)" : "rgba(226, 244, 241, 0.065)";
  const scaleBorder = isLight ? "rgba(8, 38, 49, 0.14)" : "rgba(226, 244, 241, 0.14)";
  const crosshairColor = isLight ? "rgba(8, 38, 49, 0.28)" : "rgba(226, 244, 241, 0.28)";
  const crosshairLabelBg = isLight ? "#0f2c38" : "#123442";
  const volumeUp = withAlpha(up, 0.36);
  const volumeDown = withAlpha(down, 0.36);

  const ma20Color = isLight ? "#0284c7" : "#38bdf8";
  const ma50Color = isLight ? "#d97706" : "#fbbf24";
  const ma200Color = isLight ? "#7c3aed" : "#c084fc";

  const supportTheme: SupportZoneTheme = isLight
    ? {
        fillColor: "rgba(6, 127, 107, 0.10)",
        fillEdgeColor: "rgba(6, 127, 107, 0.03)",
        borderColor: "rgba(6, 127, 107, 0.42)",
        badgeBackground: "rgba(255, 255, 255, 0.80)",
        textColor: "#067f6b",
        sheenColor: "rgba(255, 255, 255, 0.70)",
        shadowColor: "rgba(8, 38, 49, 0.12)",
        badgeAlign: "left",
      }
    : {
        fillColor: "rgba(56, 240, 200, 0.11)",
        fillEdgeColor: "rgba(56, 240, 200, 0.03)",
        borderColor: "rgba(56, 240, 200, 0.44)",
        badgeBackground: "rgba(8, 28, 38, 0.78)",
        textColor: "#38f0c8",
        sheenColor: "rgba(255, 255, 255, 0.18)",
        shadowColor: "rgba(0, 0, 0, 0.34)",
        badgeAlign: "left",
      };

  const resistanceTheme: SupportZoneTheme = isLight
    ? {
        fillColor: "rgba(208, 52, 82, 0.09)",
        fillEdgeColor: "rgba(208, 52, 82, 0.025)",
        borderColor: "rgba(208, 52, 82, 0.42)",
        badgeBackground: "rgba(255, 255, 255, 0.80)",
        textColor: "#d03452",
        sheenColor: "rgba(255, 255, 255, 0.70)",
        shadowColor: "rgba(8, 38, 49, 0.12)",
        badgeAlign: "right",
      }
    : {
        fillColor: "rgba(255, 107, 129, 0.10)",
        fillEdgeColor: "rgba(255, 107, 129, 0.03)",
        borderColor: "rgba(255, 107, 129, 0.44)",
        badgeBackground: "rgba(8, 28, 38, 0.78)",
        textColor: "#ff6b81",
        sheenColor: "rgba(255, 255, 255, 0.18)",
        shadowColor: "rgba(0, 0, 0, 0.34)",
        badgeAlign: "right",
      };

  return {
    panel,
    ink,
    line,
    up,
    down,
    hi,
    gridLine,
    scaleBorder,
    crosshairColor,
    crosshairLabelBg,
    volumeUp,
    volumeDown,
    ma20Color,
    ma50Color,
    ma200Color,
    supportTheme,
    resistanceTheme,
  };
}

export default function StockPriceChart({
  symbol,
  timeframe,
  barInterval,
  onTimeframeChange,
  onResetToDaily,
  onChartDataLoaded,
  fairValue,
  hardStop,
  bulkDeals = [],
  blockDeals = [],
  nextEarningsDate,
  daysToEarnings,
}: StockPriceChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRefs = useRef<ChartRefs>({
    chart: null,
    ma20Series: null,
    ma50Series: null,
    ma200Series: null,
    candleSeries: null,
    volumeSeries: null,
    supportPrimitive: null,
    resistancePrimitive: null,
    intradayMaLines: [],
    levelLines: [],
  });
  const lastAppliedThemeNonceRef = useRef<number>(0);

  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [chartData, setChartData] = useState<StockChartData | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [colorSchemeNonce, setColorSchemeNonce] = useState(0);
  const [hoveredBar, setHoveredBar] = useState<{ candle: ChartCandle; prevClose: number | null } | null>(null);
  const onChartDataLoadedRef = useRef(onChartDataLoaded);
  onChartDataLoadedRef.current = onChartDataLoaded;
  const [overlays, setOverlays] = useState<OverlayVisibility>({
    ma20: true,
    ma50: true,
    ma200: true,
    support: true,
    resistance: true,
    levels: true,
    events: true,
  });

  useEffect(() => {
    const bump = () => setColorSchemeNonce((n) => n + 1);
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    mq?.addEventListener("change", bump);

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.attributeName === "data-theme") {
          bump();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      mq?.removeEventListener("change", bump);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setStatus("loading");
    setErrorMessage(null);
    setChartData(null);
    onChartDataLoadedRef.current?.(null);

    const url = `${API_BASE}/api/stocks/${encodeURIComponent(symbol)}/chart?range=${encodeURIComponent(timeframe)}&interval=${encodeURIComponent(barInterval)}`;
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.detail || `Chart data is unavailable (${response.status}).`);
        }
        return response.json() as Promise<StockChartData>;
      })
      .then((data) => {
        if (!active) return;
        const hasDaily = Boolean(data.daily_candles?.length);
        const hasCandles = Boolean(data.candles?.length);
        if (!hasDaily && !hasCandles) {
          setErrorMessage("No price history returned for this symbol.");
          setStatus("error");
          return;
        }
        setChartData(data);
        onChartDataLoadedRef.current?.(data);
        setStatus("ready");
      })
      .catch((err: unknown) => {
        if (active && !controller.signal.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Price chart data is unavailable right now.");
          setStatus("error");
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [symbol, timeframe, barInterval, attempt]);

  const activeCandles = useMemo(() => {
    if (!chartData) return [];
    if (chartData.candles?.length) return sanitizeCandles(chartData.candles);
    if (barInterval === "1d") {
      const daily = sanitizeCandles(chartData.daily_candles || []);
      if (timeframe === "1w") return daily.slice(-7);
      if (timeframe === "3m") return daily.slice(-63);
      if (timeframe === "6m") return daily.slice(-126);
      return daily;
    }
    return [];
  }, [chartData, timeframe, barInterval]);

  const activeCandlesRef = useRef<ChartCandle[]>(activeCandles);
  activeCandlesRef.current = activeCandles;

  const dealMarkers = useMemo<SeriesMarker<Time>[]>(() => {
    if (barInterval !== "1d" || !activeCandles.length) return [];
    const palette = getChartPalette();
    const dateToTime = new Map<string, UTCTimestamp>();
    for (const c of activeCandles) {
      dateToTime.set(candleDateIso(c.time), c.time as UTCTimestamp);
    }

    const markers: SeriesMarker<Time>[] = [];
    const allDeals = [
      ...blockDeals.map((d) => ({ kind: "BLK", deal: d })),
      ...bulkDeals.map((d) => ({ kind: "BULK", deal: d })),
    ];

    for (const item of allDeals) {
      const iso = parseDealDateIso(item.deal);
      if (!iso) continue;
      const t = dateToTime.get(iso);
      if (!t) continue;
      const side = dealSide(item.deal);
      markers.push({
        time: t,
        position: side === "BUY" ? "belowBar" : "aboveBar",
        color: side === "BUY" ? palette.up : palette.down,
        shape: side === "BUY" ? "arrowUp" : "arrowDown",
        text: `${item.kind} ${side === "BUY" ? "B" : "S"}`,
      });
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    return markers;
  }, [activeCandles, barInterval, bulkDeals, blockDeals, colorSchemeNonce]);

  useEffect(() => {
    setHoveredBar(null);
    const host = hostRef.current;
    if (!host || !chartData || status !== "ready" || !activeCandles.length) {
      chartRefs.current = {
        chart: null,
        ma20Series: null,
        ma50Series: null,
        ma200Series: null,
        candleSeries: null,
        volumeSeries: null,
        supportPrimitive: null,
        resistancePrimitive: null,
        intradayMaLines: [],
        levelLines: [],
      };
      return;
    }

    const palette = getChartPalette();
    const isIntraday = barInterval !== "1d";
    lastAppliedThemeNonceRef.current = colorSchemeNonce;

    const chart = createChart(host, {
      width: host.clientWidth || 600,
      height: host.clientHeight || 420,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: palette.ink,
        fontFamily: "Inter, system-ui, sans-serif",
      },
      grid: {
        vertLines: { color: palette.gridLine },
        horzLines: { color: palette.gridLine },
      },
      rightPriceScale: { borderColor: palette.scaleBorder },
      timeScale: {
        borderColor: palette.scaleBorder,
        timeVisible: isIntraday,
        secondsVisible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshairColor,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
        horzLine: {
          color: palette.crosshairColor,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: palette.up,
      downColor: palette.down,
      borderVisible: false,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
    });
    candleSeries.setData(
      activeCandles.map((candle) => ({
        time: candle.time as UTCTimestamp,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })),
    );

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volumeSeries.setData(
      activeCandles.map((candle) => ({
        time: candle.time as UTCTimestamp,
        value: candle.volume,
        color: candle.close >= candle.open ? palette.volumeUp : palette.volumeDown,
      })),
    );
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    const supportZones = chartData.support_zones || [];
    const supportPrimitive = new SupportZonesPrimitive(
      overlays.support ? supportZones : [],
      palette.supportTheme,
    );
    candleSeries.attachPrimitive(supportPrimitive);

    const resistanceZones = chartData.resistance_zones || [];
    const resistancePrimitive = new SupportZonesPrimitive(
      overlays.resistance ? resistanceZones : [],
      palette.resistanceTheme,
    );
    candleSeries.attachPrimitive(resistancePrimitive);

    let ma20Series: ISeriesApi<"Line"> | null = null;
    let ma50Series: ISeriesApi<"Line"> | null = null;
    let ma200Series: ISeriesApi<"Line"> | null = null;
    const intradayMaLines: IPriceLine[] = [];

    if (!isIntraday) {
      const startTime = activeCandles[0].time;
      const ma = chartData.moving_averages;

      ma20Series = chart.addLineSeries({
        color: palette.ma20Color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: "20D",
        visible: overlays.ma20,
      });
      ma20Series.setData(sanitizeMaPoints(ma?.ma20, startTime));

      ma50Series = chart.addLineSeries({
        color: palette.ma50Color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: "50D",
        visible: overlays.ma50,
      });
      ma50Series.setData(sanitizeMaPoints(ma?.ma50, startTime));

      ma200Series = chart.addLineSeries({
        color: palette.ma200Color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: "200D",
        visible: overlays.ma200,
      });
      ma200Series.setData(sanitizeMaPoints(ma?.ma200, startTime));
    } else {
      const latest = chartData.moving_averages?.latest;
      const specs = [
        { value: latest?.ma20, color: palette.ma20Color, title: "20 DMA", visible: overlays.ma20 },
        { value: latest?.ma50, color: palette.ma50Color, title: "50 DMA", visible: overlays.ma50 },
        { value: latest?.ma200, color: palette.ma200Color, title: "200 DMA", visible: overlays.ma200 },
      ];
      for (const spec of specs) {
        if (spec.visible && spec.value != null && Number.isFinite(spec.value)) {
          intradayMaLines.push(
            candleSeries.createPriceLine({
              price: spec.value,
              color: spec.color,
              lineWidth: 2,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title: spec.title,
            }),
          );
        }
      }
    }

    const levelLines: IPriceLine[] = [];
    if (overlays.levels) {
      if (fairValue != null && Number.isFinite(fairValue) && fairValue > 0) {
        levelLines.push(
          candleSeries.createPriceLine({
            price: fairValue,
            color: palette.up,
            lineWidth: 2,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: "Fair Value",
          }),
        );
      }
      if (hardStop != null && Number.isFinite(hardStop) && hardStop > 0) {
        levelLines.push(
          candleSeries.createPriceLine({
            price: hardStop,
            color: palette.down,
            lineWidth: 2,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: "Hard Stop",
          }),
        );
      }
    }

    candleSeries.setMarkers(overlays.events ? dealMarkers : []);

    chartRefs.current = {
      chart,
      ma20Series,
      ma50Series,
      ma200Series,
      candleSeries,
      volumeSeries,
      supportPrimitive,
      resistancePrimitive,
      intradayMaLines,
      levelLines,
    };

    const candleLookup = new Map<number, { candle: ChartCandle; prevClose: number | null }>();
    for (let i = 0; i < activeCandles.length; i += 1) {
      const candle = activeCandles[i];
      candleLookup.set(candle.time, {
        candle,
        prevClose: i > 0 ? activeCandles[i - 1].close : null,
      });
    }

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.point.x < 0 || param.point.y < 0 || param.time == null) {
        setHoveredBar(null);
        return;
      }
      const hit = candleLookup.get(Number(param.time));
      setHoveredBar(hit ?? null);
    };
    chart.subscribeCrosshairMove(handleCrosshairMove);

    chart.timeScale().fitContent();

    const resizeObserver = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (width > 0 && height > 0) {
        chart.applyOptions({ width, height });
      }
    });
    resizeObserver.observe(host);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      resizeObserver.disconnect();
      chart.remove();
      chartRefs.current = {
        chart: null,
        ma20Series: null,
        ma50Series: null,
        ma200Series: null,
        candleSeries: null,
        volumeSeries: null,
        supportPrimitive: null,
        resistancePrimitive: null,
        intradayMaLines: [],
        levelLines: [],
      };
    };
  }, [chartData, status, timeframe, barInterval, activeCandles]);

  // Toggle overlays, advisory price lines & theme colors smoothly without resetting zoom/pan
  useEffect(() => {
    const refs = chartRefs.current;
    if (!chartData) return;

    const palette = getChartPalette();

    if (lastAppliedThemeNonceRef.current !== colorSchemeNonce) {
      lastAppliedThemeNonceRef.current = colorSchemeNonce;
      refs.chart?.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: "transparent" },
          textColor: palette.ink,
        },
        grid: {
          vertLines: { color: palette.gridLine },
          horzLines: { color: palette.gridLine },
        },
        rightPriceScale: { borderColor: palette.scaleBorder },
        timeScale: { borderColor: palette.scaleBorder },
        crosshair: {
          vertLine: {
            color: palette.crosshairColor,
            labelBackgroundColor: palette.crosshairLabelBg,
          },
          horzLine: {
            color: palette.crosshairColor,
            labelBackgroundColor: palette.crosshairLabelBg,
          },
        },
      });
      refs.candleSeries?.applyOptions({
        upColor: palette.up,
        downColor: palette.down,
        wickUpColor: palette.up,
        wickDownColor: palette.down,
      });
      refs.volumeSeries?.setData(
        activeCandlesRef.current.map((candle) => ({
          time: candle.time as UTCTimestamp,
          value: candle.volume,
          color: candle.close >= candle.open ? palette.volumeUp : palette.volumeDown,
        })),
      );
      refs.ma20Series?.applyOptions({ color: palette.ma20Color });
      refs.ma50Series?.applyOptions({ color: palette.ma50Color });
      refs.ma200Series?.applyOptions({ color: palette.ma200Color });
    }

    refs.ma20Series?.applyOptions({ visible: overlays.ma20 });
    refs.ma50Series?.applyOptions({ visible: overlays.ma50 });
    refs.ma200Series?.applyOptions({ visible: overlays.ma200 });
    refs.supportPrimitive?.setTheme(palette.supportTheme);
    refs.resistancePrimitive?.setTheme(palette.resistanceTheme);
    refs.supportPrimitive?.setZones(overlays.support ? chartData.support_zones || [] : []);
    refs.resistancePrimitive?.setZones(overlays.resistance ? chartData.resistance_zones || [] : []);

    if (barInterval !== "1d" && refs.candleSeries) {
      for (const line of refs.intradayMaLines) {
        refs.candleSeries.removePriceLine(line);
      }
      refs.intradayMaLines = [];
      const latest = chartData.moving_averages?.latest;
      const specs = [
        { value: latest?.ma20, color: palette.ma20Color, title: "20 DMA", visible: overlays.ma20 },
        { value: latest?.ma50, color: palette.ma50Color, title: "50 DMA", visible: overlays.ma50 },
        { value: latest?.ma200, color: palette.ma200Color, title: "200 DMA", visible: overlays.ma200 },
      ];
      for (const spec of specs) {
        if (spec.visible && spec.value != null && Number.isFinite(spec.value)) {
          refs.intradayMaLines.push(
            refs.candleSeries.createPriceLine({
              price: spec.value,
              color: spec.color,
              lineWidth: 2,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title: spec.title,
            }),
          );
        }
      }
    }

    if (refs.candleSeries) {
      for (const line of refs.levelLines) {
        refs.candleSeries.removePriceLine(line);
      }
      refs.levelLines = [];
      if (overlays.levels) {
        if (fairValue != null && Number.isFinite(fairValue) && fairValue > 0) {
          refs.levelLines.push(
            refs.candleSeries.createPriceLine({
              price: fairValue,
              color: palette.up,
              lineWidth: 2,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: "Fair Value",
            }),
          );
        }
        if (hardStop != null && Number.isFinite(hardStop) && hardStop > 0) {
          refs.levelLines.push(
            refs.candleSeries.createPriceLine({
              price: hardStop,
              color: palette.down,
              lineWidth: 2,
              lineStyle: LineStyle.Dotted,
              axisLabelVisible: true,
              title: "Hard Stop",
            }),
          );
        }
      }
      refs.candleSeries.setMarkers(overlays.events ? dealMarkers : []);
    }
  }, [overlays, chartData, barInterval, fairValue, hardStop, dealMarkers, colorSchemeNonce]);

  const latestMa = chartData?.moving_averages?.latest;
  const supportCount = chartData?.support_zones?.length || 0;
  const resistanceCount = chartData?.resistance_zones?.length || 0;
  const dealCount = bulkDeals.length + blockDeals.length;
  const hasLevels =
    (fairValue != null && Number.isFinite(fairValue) && fairValue > 0) ||
    (hardStop != null && Number.isFinite(hardStop) && hardStop > 0);
  const intradayEmpty = status === "ready" && barInterval !== "1d" && !activeCandles.length;

  const activeHudBar = useMemo(() => {
    if (hoveredBar) return hoveredBar;
    if (!activeCandles.length) return null;
    const lastIdx = activeCandles.length - 1;
    return {
      candle: activeCandles[lastIdx],
      prevClose: lastIdx > 0 ? activeCandles[lastIdx - 1].close : null,
    };
  }, [hoveredBar, activeCandles]);

  const hudStats = useMemo(() => {
    if (!activeHudBar) return null;
    const { candle, prevClose } = activeHudBar;
    const base = prevClose != null && prevClose > 0 ? prevClose : candle.open;
    const changePct = base > 0 ? ((candle.close - base) / base) * 100 : 0;
    return {
      candle,
      timeLabel: formatHudTimestamp(candle.time, barInterval !== "1d"),
      changePct,
      isUp: changePct >= 0,
      isCandleUp: candle.close >= candle.open,
    };
  }, [activeHudBar, barInterval]);

  const toggleOverlay = (key: keyof OverlayVisibility) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="stock-chart-stack">
      <div className="stock-chart-overlays" role="group" aria-label="Chart technical overlays">
        <button
          type="button"
          className={`overlay-pill ${overlays.ma20 ? "is-active" : ""}`}
          aria-pressed={overlays.ma20}
          onClick={() => toggleOverlay("ma20")}
        >
          <span className="overlay-dot is-ma20" aria-hidden="true" />
          <span>20 DMA</span>
          {latestMa?.ma20 != null && <strong>{formatPrice(latestMa.ma20)}</strong>}
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.ma50 ? "is-active" : ""}`}
          aria-pressed={overlays.ma50}
          onClick={() => toggleOverlay("ma50")}
        >
          <span className="overlay-dot is-ma50" aria-hidden="true" />
          <span>50 DMA</span>
          {latestMa?.ma50 != null && <strong>{formatPrice(latestMa.ma50)}</strong>}
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.ma200 ? "is-active" : ""}`}
          aria-pressed={overlays.ma200}
          onClick={() => toggleOverlay("ma200")}
        >
          <span className="overlay-dot is-ma200" aria-hidden="true" />
          <span>200 DMA</span>
          {latestMa?.ma200 != null && <strong>{formatPrice(latestMa.ma200)}</strong>}
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.support ? "is-active" : ""}`}
          aria-pressed={overlays.support}
          onClick={() => toggleOverlay("support")}
        >
          <span className="overlay-band-swatch" aria-hidden="true" />
          <span>Support{supportCount > 0 ? ` (${supportCount})` : ""}</span>
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.resistance ? "is-active" : ""}`}
          aria-pressed={overlays.resistance}
          onClick={() => toggleOverlay("resistance")}
        >
          <span className="overlay-band-swatch is-res" aria-hidden="true" />
          <span>Resistance{resistanceCount > 0 ? ` (${resistanceCount})` : ""}</span>
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.levels ? "is-active" : ""}`}
          aria-pressed={overlays.levels}
          onClick={() => toggleOverlay("levels")}
          disabled={!hasLevels}
          title={hasLevels ? "Toggle Fair Value & Hard Stop price lines" : "Waiting for analysis levels"}
        >
          <span className="overlay-dot is-fv" aria-hidden="true" />
          <span>FV / Stop</span>
          {fairValue != null && fairValue > 0 && <strong>{formatPrice(fairValue)}</strong>}
        </button>
        <button
          type="button"
          className={`overlay-pill ${overlays.events ? "is-active" : ""}`}
          aria-pressed={overlays.events}
          onClick={() => toggleOverlay("events")}
        >
          <span className="overlay-dot is-ev" aria-hidden="true" />
          <span>Events &amp; Deals{dealCount > 0 ? ` (${dealCount})` : ""}</span>
        </button>
      </div>

      <div className="stock-price-chart-shell" aria-label={`${symbol} price chart`}>
        <div ref={hostRef} className="stock-price-chart-host" />
        {status === "ready" && !intradayEmpty && hudStats && (
          <div className="chart-ohlcv-hud" aria-label="Crosshair candle OHLCV readout">
            <span className="chart-hud-time">{hudStats.timeLabel}</span>
            <span className="chart-hud-item">
              O <strong className={hudStats.isCandleUp ? "up" : "dn"}>{formatPrice(hudStats.candle.open)}</strong>
            </span>
            <span className="chart-hud-item">
              H <strong className={hudStats.isCandleUp ? "up" : "dn"}>{formatPrice(hudStats.candle.high)}</strong>
            </span>
            <span className="chart-hud-item">
              L <strong className={hudStats.isCandleUp ? "up" : "dn"}>{formatPrice(hudStats.candle.low)}</strong>
            </span>
            <span className="chart-hud-item">
              C <strong className={hudStats.isCandleUp ? "up" : "dn"}>{formatPrice(hudStats.candle.close)}</strong>
            </span>
            <span className={`chart-hud-chg ${hudStats.isUp ? "up" : "dn"}`}>
              {formatPct(hudStats.changePct)}
            </span>
            <span className="chart-hud-vol">
              Vol <strong>{formatCompactVolume(hudStats.candle.volume)}</strong>
            </span>
          </div>
        )}
        {overlays.events && (daysToEarnings != null || dealCount > 0) && status === "ready" && !intradayEmpty && (
          <div
            className="stock-chart-events-chip"
            style={{ top: "auto", bottom: 34, left: 10 }}
            aria-label="Upcoming events and institutional deals"
          >
            {daysToEarnings != null && (
              <span>
                Earnings: <strong>{daysToEarnings <= 0 ? "Today" : `${daysToEarnings}d`}</strong>
                {nextEarningsDate ? ` (${nextEarningsDate})` : ""}
              </span>
            )}
            {dealCount > 0 && (
              <span>
                Block/Bulk: <strong>{dealCount}</strong>
              </span>
            )}
          </div>
        )}
        {(status !== "ready" || intradayEmpty) && (
          <div
            className={`stock-chart-message ${status === "error" ? "is-error" : ""}`}
            role={status === "error" ? "alert" : "status"}
          >
            {status === "error" ? (
              <>
                <span>{errorMessage || "Price chart data is unavailable right now."}</span>
                <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
              </>
            ) : intradayEmpty ? (
              <>
                <span>{barInterval} candles are unavailable right now.</span>
                {Boolean(chartData?.daily_candles?.length) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onResetToDaily) onResetToDaily();
                      else onTimeframeChange("6m");
                    }}
                  >
                    View 6M · 1D chart
                  </button>
                )}
              </>
            ) : (
              "Loading price chart & technicals…"
            )}
          </div>
        )}
      </div>
    </div>
  );
}
