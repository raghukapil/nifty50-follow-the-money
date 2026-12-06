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
  fillEdgeColor?: string;
  borderColor: string;
  badgeBackground: string;
  textColor: string;
  sheenColor?: string;
  shadowColor?: string;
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
      const placedPillYs: number[] = [];

      for (const zone of this._zones) {
        if (!Number.isFinite(zone.low) || !Number.isFinite(zone.high)) continue;
        const zoneLow = Math.min(zone.low, zone.high);
        const zoneHigh = Math.max(zone.low, zone.high);
        const yHigh = this._series.priceToCoordinate(zoneHigh);
        const yLow = this._series.priceToCoordinate(zoneLow);
        if (yHigh === null || yLow === null || !Number.isFinite(yHigh) || !Number.isFinite(yLow)) continue;

        const rawTop = Math.min(yHigh, yLow);
        const rawHeight = Math.abs(yLow - yHigh);
        const bandHeight = Math.max(rawHeight, 4);
        const bandTop = rawHeight < 4 ? rawTop - (4 - rawHeight) / 2 : rawTop;
        const bandBottom = bandTop + bandHeight;

        if (bandBottom < 0 || bandTop > height) continue;

        const edgeFill = this._theme.fillEdgeColor ?? this._theme.fillColor;
        const zoneGradient = ctx.createLinearGradient(0, bandTop, 0, bandBottom);
        zoneGradient.addColorStop(0, edgeFill);
        zoneGradient.addColorStop(0.5, this._theme.fillColor);
        zoneGradient.addColorStop(1, edgeFill);
        ctx.fillStyle = zoneGradient;
        ctx.fillRect(0, bandTop, width, bandHeight);

        ctx.strokeStyle = this._theme.borderColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(bandTop) + 0.5);
        ctx.lineTo(width, Math.round(bandTop) + 0.5);
        if (bandHeight >= 6) {
          ctx.moveTo(0, Math.round(bandBottom) - 0.5);
          ctx.lineTo(width, Math.round(bandBottom) - 0.5);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        const labelText = `${zone.label} ${formatZonePrice(zoneLow)}–${formatZonePrice(zoneHigh)}`;
        const metrics = ctx.measureText(labelText);
        const padX = 8;
        const dotRadius = 2.5;
        const dotGap = 6;
        const pillHeight = 18;
        const pillRadius = pillHeight / 2;
        const pillWidth = metrics.width + padX * 2 + dotRadius * 2 + dotGap;
        const pillX =
          this._theme.badgeAlign === "right"
            ? Math.max(8, width - pillWidth - 8)
            : 8;
        const rawPillY = bandHeight >= 22 ? bandTop + (bandHeight - pillHeight) / 2 : bandTop - pillHeight - 4;
        let pillY = Math.max(6, Math.min(height - pillHeight - 6, rawPillY));
        for (const prevY of placedPillYs) {
          if (Math.abs(pillY - prevY) < pillHeight + 4) {
            const shiftedDown = prevY + pillHeight + 4;
            const shiftedUp = prevY - pillHeight - 4;
            if (shiftedDown <= height - pillHeight - 6) {
              pillY = shiftedDown;
            } else if (shiftedUp >= 6) {
              pillY = shiftedUp;
            }
          }
        }
        placedPillYs.push(pillY);

        ctx.save();
        ctx.shadowColor = this._theme.shadowColor ?? "rgba(0, 0, 0, 0.2)";
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = this._theme.badgeBackground;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillWidth, pillHeight, pillRadius);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = this._theme.borderColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(pillX + 0.5, pillY + 0.5, pillWidth - 1, pillHeight - 1, pillRadius);
        ctx.stroke();

        ctx.strokeStyle = this._theme.sheenColor ?? "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pillX + pillRadius, pillY + 1.25);
        ctx.lineTo(pillX + pillWidth - pillRadius, pillY + 1.25);
        ctx.stroke();

        const dotX = pillX + padX + dotRadius;
        const dotY = pillY + pillHeight / 2;
        ctx.fillStyle = this._theme.textColor;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = this._theme.textColor;
        ctx.fillText(labelText, dotX + dotRadius + dotGap, dotY + 0.5);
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

  setTheme(theme: SupportZoneTheme): void {
    this.theme = theme;
    this._requestUpdate?.();
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }
}
