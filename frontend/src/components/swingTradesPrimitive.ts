import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  SeriesAttachedParameter,
  SeriesPrimitivePaneViewZOrder,
  SeriesType,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import type { SwingTrade } from "../types";

export interface SwingTradesTheme {
  rewardFill: string;
  rewardFillHot: string;
  riskFill: string;
  riskFillHot: string;
  entryStroke: string;
  winColor: string;
  lossColor: string;
  liveColor: string;
  tagText: string;
}

export interface ResolvedSwingTradeBox {
  trade: SwingTrade;
  tIn: number;
  tOut: number | null;
  isHot: boolean;
}

class SwingTradesRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _boxes: ResolvedSwingTradeBox[];
  private readonly _chart: IChartApi;
  private readonly _series: ISeriesApi<SeriesType, Time>;
  private readonly _theme: SwingTradesTheme;

  constructor(
    boxes: ResolvedSwingTradeBox[],
    chart: IChartApi,
    series: ISeriesApi<SeriesType, Time>,
    theme: SwingTradesTheme,
  ) {
    this._boxes = boxes;
    this._chart = chart;
    this._series = series;
    this._theme = theme;
  }

  draw(target: CanvasRenderingTarget2D): void {
    if (!this._boxes.length) return;
    target.useMediaCoordinateSpace((scope) => {
      const { context: ctx, mediaSize } = scope;
      const width = mediaSize.width;
      const height = mediaSize.height;
      if (width <= 0 || height <= 0) return;

      const ts = this._chart.timeScale();
      ctx.save();
      ctx.font = "700 10px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";

      for (const item of this._boxes) {
        const { trade: t, tIn, tOut, isHot } = item;
        const isOpen = t.status !== "CLOSED";
        const xInRaw = ts.timeToCoordinate(tIn as UTCTimestamp);
        if (xInRaw === null) continue;
        const xIn = Number(xInRaw);

        let xOut = width - 4;
        if (!isOpen && tOut !== null) {
          const xOutRaw = ts.timeToCoordinate(tOut as UTCTimestamp);
          if (xOutRaw === null) continue;
          xOut = Math.max(xIn + 14, Number(xOutRaw));
        } else {
          xOut = Math.max(xIn + 44, width - 6);
        }

        if (xOut < 0 || xIn > width) continue;

        const yEntry = this._series.priceToCoordinate(t.p_in);
        const yStop = this._series.priceToCoordinate(t.stop);
        if (yEntry === null || yStop === null) continue;
        const yTarget = t.target != null ? this._series.priceToCoordinate(t.target) : null;

        const boxW = Math.max(8, xOut - xIn);
        ctx.globalAlpha = isHot ? 1 : isOpen ? 0.92 : 0.78;

        if (yTarget !== null) {
          ctx.fillStyle = isHot ? this._theme.rewardFillHot : this._theme.rewardFill;
          ctx.fillRect(xIn, Math.min(yEntry, yTarget), boxW, Math.abs(yTarget - yEntry));
        }

        ctx.fillStyle = isHot ? this._theme.riskFillHot : this._theme.riskFill;
        ctx.fillRect(xIn, Math.min(yEntry, yStop), boxW, Math.abs(yStop - yEntry));

        // Entry level line
        ctx.strokeStyle = this._theme.entryStroke;
        ctx.lineWidth = isHot ? 1.5 : 1;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(xIn, Math.round(yEntry) + 0.5);
        ctx.lineTo(xOut, Math.round(yEntry) + 0.5);
        ctx.stroke();

        // Exit path dashed line + dot for closed trades
        if (!isOpen && t.p_out != null) {
          const yExit = this._series.priceToCoordinate(t.p_out);
          if (yExit !== null) {
            const win = (t.R ?? 0) > 0;
            const pathCol = win ? this._theme.winColor : this._theme.lossColor;
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = pathCol;
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(xIn, yEntry);
            ctx.lineTo(xOut, yExit);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = pathCol;
            ctx.beginPath();
            ctx.arc(xOut, yExit, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Top badge pill
        const rVal = t.R ?? 0;
        const pctPart = t.pct != null ? ` · ${t.pct > 0 ? "+" : ""}${t.pct}%` : "";
        const label = isOpen
          ? `${t.status} LONG · SL ₹${t.stop}${t.target ? ` · T ₹${t.target}` : ""}`
          : `LONG ${rVal > 0 ? "+" : ""}${rVal}R${pctPart}`;
        const pillW = ctx.measureText(label).width + 10;
        const pillH = 15;
        const topY = Math.max(18, Math.min(yEntry, yStop, yTarget ?? yEntry) - 4);
        const pillX = Math.max(4, Math.min(xIn, width - pillW - 4));
        const pillY = topY - pillH;
        const pillColor = isOpen
          ? this._theme.liveColor
          : rVal > 0
            ? this._theme.winColor
            : this._theme.lossColor;

        ctx.fillStyle = pillColor;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, 4);
        ctx.fill();

        ctx.fillStyle = this._theme.tagText;
        ctx.fillText(label, pillX + 5, pillY + pillH / 2 + 0.5);
      }

      ctx.restore();
    });
  }
}

class SwingTradesPaneView implements ISeriesPrimitivePaneView {
  private readonly _source: SwingTradesPrimitive;

  constructor(source: SwingTradesPrimitive) {
    this._source = source;
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): ISeriesPrimitivePaneRenderer | null {
    const { chart, series, boxes, theme } = this._source;
    if (!chart || !series || !boxes.length) return null;
    return new SwingTradesRenderer(boxes, chart, series, theme);
  }
}

export class SwingTradesPrimitive implements ISeriesPrimitive<Time> {
  boxes: ResolvedSwingTradeBox[] = [];
  theme: SwingTradesTheme;
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate?: () => void;
  private readonly _paneViews: SwingTradesPaneView[];

  constructor(boxes: ResolvedSwingTradeBox[], theme: SwingTradesTheme) {
    this.boxes = boxes;
    this.theme = theme;
    this._paneViews = [new SwingTradesPaneView(this)];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this._requestUpdate = undefined;
  }

  setBoxes(boxes: ResolvedSwingTradeBox[]): void {
    this.boxes = boxes;
    this._requestUpdate?.();
  }

  setTheme(theme: SwingTradesTheme): void {
    this.theme = theme;
    this._requestUpdate?.();
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }
}
