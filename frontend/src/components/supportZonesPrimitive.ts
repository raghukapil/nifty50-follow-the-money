import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type {
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  SeriesAttachedParameter,
  SeriesPrimitivePaneViewZOrder,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { SupportZone } from "../types";

export interface SupportZoneTheme {
  fillColor: string;
  borderColor: string;
  badgeBackground: string;
  textColor: string;
  badgeAlign?: "left" | "right";
}

function formatZonePrice(value: number): string {
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

class SupportZonesRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly _zones: SupportZone[];
  private readonly _series: ISeriesApi<SeriesType, Time>;
  private readonly _theme: SupportZoneTheme;

  constructor(
    zones: SupportZone[],
    series: ISeriesApi<SeriesType, Time>,
    theme: SupportZoneTheme,
  ) {
    this._zones = zones;
    this._series = series;
    this._theme = theme;
  }

  draw(target: CanvasRenderingTarget2D): void {
    if (!this._zones.length) return;
    target.useMediaCoordinateSpace((scope) => {
      const { context: ctx, mediaSize } = scope;
      const width = mediaSize.width;
      const height = mediaSize.height;
      if (width <= 0 || height <= 0) return;

      ctx.save();
      ctx.font = "600 10.5px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";

      for (const zone of this._zones) {
        const yHigh = this._series.priceToCoordinate(zone.high);
        const yLow = this._series.priceToCoordinate(zone.low);
        if (yHigh === null || yLow === null) continue;

        const rawTop = Math.min(yHigh, yLow);
        const rawHeight = Math.abs(yLow - yHigh);
        const bandHeight = Math.max(rawHeight, 4);
        const bandTop = rawHeight < 4 ? rawTop - (4 - rawHeight) / 2 : rawTop;
        const bandBottom = bandTop + bandHeight;

        if (bandBottom < 0 || bandTop > height) continue;

        ctx.fillStyle = this._theme.fillColor;
        ctx.fillRect(0, bandTop, width, bandHeight);

        ctx.strokeStyle = this._theme.borderColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(bandTop) + 0.5);
        ctx.lineTo(width, Math.round(bandTop) + 0.5);
        if (bandHeight >= 6) {
          ctx.moveTo(0, Math.round(bandBottom) - 0.5);
          ctx.lineTo(width, Math.round(bandBottom) - 0.5);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        const labelText = `${zone.label} ${formatZonePrice(zone.low)}–${formatZonePrice(zone.high)}`;
        const metrics = ctx.measureText(labelText);
        const padX = 6;
        const pillWidth = metrics.width + padX * 2;
        const pillHeight = 16;
        const pillX =
          this._theme.badgeAlign === "right"
            ? Math.max(8, width - pillWidth - 8)
            : 8;
        const rawPillY = bandHeight >= 20 ? bandTop + (bandHeight - pillHeight) / 2 : bandTop - pillHeight - 3;
        const pillY = Math.max(4, Math.min(height - pillHeight - 4, rawPillY));

        ctx.fillStyle = this._theme.badgeBackground;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillWidth, pillHeight, 4);
        ctx.fill();

        ctx.strokeStyle = this._theme.borderColor;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = this._theme.textColor;
        ctx.fillText(labelText, pillX + padX, pillY + pillHeight / 2 + 0.5);
      }

      ctx.restore();
    });
  }
}

class SupportZonesPaneView implements ISeriesPrimitivePaneView {
  private readonly _source: SupportZonesPrimitive;

  constructor(source: SupportZonesPrimitive) {
    this._source = source;
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): ISeriesPrimitivePaneRenderer | null {
    const series = this._source.series;
    if (!series || !this._source.zones.length) return null;
    return new SupportZonesRenderer(this._source.zones, series, this._source.theme);
  }
}

export class SupportZonesPrimitive implements ISeriesPrimitive<Time> {
  zones: SupportZone[] = [];
  theme: SupportZoneTheme;
  series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate?: () => void;
  private readonly _paneViews: SupportZonesPaneView[];

  constructor(zones: SupportZone[], theme: SupportZoneTheme) {
    this.zones = zones;
    this.theme = theme;
    this._paneViews = [new SupportZonesPaneView(this)];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this._requestUpdate = undefined;
  }

  setZones(zones: SupportZone[]): void {
    this.zones = zones;
    this._requestUpdate?.();
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }
}
