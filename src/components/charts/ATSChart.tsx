'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  LineStyle,
  type Time,
} from 'lightweight-charts';
import { BollingerBandCloudPrimitive } from '@/components/charts/bollingerBandPrimitive';
import type { CrosshairSyncBus } from '@/components/charts/crosshairSyncBus';
import { ParabolicSARDotsPrimitive } from '@/components/charts/parabolicSarPrimitive';
import { Badge } from '@/components/ui/badge';
import { flattenTimeframeBaselines } from '@/lib/atsIndicators';
import { findCorrespondingBarForDate } from '@/lib/dataResampler';
import { cn, formatPrice } from '@/lib/utils';
import type { ATSUIPreferences } from '@/store/useATSStore';
import {
  type AssetCategory,
  type ATSBaseline,
  type OHLCVBar,
  TIMEFRAME_LABELS,
  type TimeframeATSData,
} from '@/types/ats';

export interface ATSChartProps {
  data: TimeframeATSData;
  category: AssetCategory;
  livePrice: number;
  preferences: ATSUIPreferences;
  syncBus?: CrosshairSyncBus;
  measureMode?: boolean;
  isHighlightedWallTimeframe?: boolean;
  wallHighlightType?: 'SUPPORT' | 'RESISTANCE' | null;
  /** Screener-matched Jack/Oggy labels for this timeframe — always plotted if unbroken */
  matchedBaselineLabels?: string[];
  onExpand?: () => void;
  isExpanded?: boolean;
}

interface MeasureAnchorPoint {
  price: number;
  logicalIdx: number;
  date: string | null;
  rawX: number;
  rawY: number;
}

interface MeasureState {
  start: MeasureAnchorPoint;
  end: MeasureAnchorPoint;
  locked: boolean;
}

function formatMeasureDuration(
  dateA: string | null,
  dateB: string | null
): string {
  if (!dateA || !dateB) return '';
  const msA = Date.parse(dateA);
  const msB = Date.parse(dateB);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return '';
  const days = Math.round(Math.abs(msB - msA) / 86_400_000);
  if (days >= 365) {
    const yrs = (days / 365.25).toFixed(1);
    return `${days}d (${yrs}y)`;
  }
  return `${days}d`;
}

const JACK_SHORT_NAMES: Record<string, string> = {
  Jack_Minus1: 'Jack -1',
  Jack_0: 'Jack 0',
  Jack_Plus1: 'Jack +1',
};

const OGGY_SHORT_NAMES: Record<string, string> = {
  Oggy_Minus1: 'Oggy -1',
  Oggy_0: 'Oggy 0',
  Oggy_Plus1: 'Oggy +1',
};

export const ATSChart: React.FC<ATSChartProps> = ({
  data,
  category,
  livePrice,
  preferences,
  syncBus,
  measureMode = false,
  isHighlightedWallTimeframe = false,
  wallHighlightType = null,
  matchedBaselineLabels,
  onExpand,
  isExpanded = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const barSeriesRef = useRef<ISeriesApi<'Bar'> | null>(null);
  const bbUpperAreaSeriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const sma20LineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const sma7LineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerLineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbCloudPrimitiveRef = useRef<BollingerBandCloudPrimitive | null>(null);
  const sarPrimitiveRef = useRef<ParabolicSARDotsPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const isProgrammaticSyncRef = useRef(false);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const [measure, setMeasure] = useState<MeasureState | null>(null);
  const [, setMeasureRenderTick] = useState(0);

  const latestBar =
    data.bars.length > 0 ? data.bars[data.bars.length - 1] : null;
  const [hudBar, setHudBar] = useState<OHLCVBar | null>(latestBar);

  useEffect(() => {
    setHudBar(data.bars.length > 0 ? data.bars[data.bars.length - 1] : null);
    setMeasure(null);
  }, [data.bars]);

  // Disable chart pan-drag while Measure mode is active
  useEffect(() => {
    const chart = chartRef.current;
    if (chart) {
      chart.applyOptions({
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: !measureMode,
          horzTouchDrag: !measureMode,
          vertTouchDrag: !measureMode,
        },
      });
    }
    if (!measureMode) {
      setMeasure((prev) => (prev?.locked ? prev : null));
    }
  }, [measureMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMeasure(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Re-project locked measurement box whenever user zooms or pans the chart
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onRangeChange = () => {
      setMeasureRenderTick((t) => (t + 1) % 10000);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);
    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
    };
  }, [category]);

  // 1. Initialize Light-Theme Chart with Black OHLC Bars, Yellow BB Cloud, M7/M20 & SAR Wilder AT.S
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const pricePrecision =
      category === 'forex' ? 5 : livePrice < 1 ? 5 : livePrice < 10 ? 4 : 2;
    const minMove = Number((1 / Math.pow(10, pricePrecision)).toFixed(6));

    const chart = createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: '#ffffff' },
        textColor: '#334155',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#e5e7eb' },
        horzLines: { color: '#e5e7eb' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#64748b',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0f172a',
        },
        horzLine: {
          color: '#64748b',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#0f172a',
        },
      },
      rightPriceScale: {
        borderColor: '#cbd5e1',
        scaleMargins: { top: 0.09, bottom: 0.09 },
      },
      timeScale: {
        borderColor: '#cbd5e1',
        timeVisible: false,
        rightOffset: 4,
      },
      handleScroll: true,
      handleScale: true,
    });

    // 1. Bollinger Band Upper + Warm Light-Yellow Bounded Cloud (thin lineWidth: 1)
    const bbUpperArea = chart.addAreaSeries({
      lineColor: '#16a34a',
      topColor: 'rgba(254, 249, 195, 0.0)',
      bottomColor: 'rgba(254, 249, 195, 0.0)',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      priceFormat: { type: 'price', precision: pricePrecision, minMove },
    });

    const bbCloud = new BollingerBandCloudPrimitive('rgba(254, 249, 195, 0.78)');
    bbUpperArea.attachPrimitive(bbCloud);

    // 2. M20 (SMA 20 / BB Mid) — Green or Red (thin lineWidth: 1)
    const sma20Line = chart.addLineSeries({
      color: '#16a34a',
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      priceFormat: { type: 'price', precision: pricePrecision, minMove },
    });

    // 3. M7 (SMA 7) — Green or Red (thin lineWidth: 1)
    const sma7Line = chart.addLineSeries({
      color: '#16a34a',
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      priceFormat: { type: 'price', precision: pricePrecision, minMove },
    });

    // 4. Bollinger Band Lower — Green or Red (thin lineWidth: 1)
    const bbLowerLine = chart.addLineSeries({
      color: '#16a34a',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      priceFormat: { type: 'price', precision: pricePrecision, minMove },
    });

    // 5. OHLC Bar Series (native handles autoscale/crosshair/Y-axis; canvas renders exact 1.35px black bars)
    const barSeries = chart.addBarSeries({
      upColor: 'rgba(0, 0, 0, 0)',
      downColor: 'rgba(0, 0, 0, 0)',
      openVisible: true,
      thinBars: true,
      priceFormat: { type: 'price', precision: pricePrecision, minMove },
    });

    // 6. SAR Wilder AT.S circles + Setup 1-2-3-4 ("2 billes noires" & Signal Orange/Vert)
    const sarPrimitive = new ParabolicSARDotsPrimitive();
    barSeries.attachPrimitive(sarPrimitive);

    chartRef.current = chart;
    barSeriesRef.current = barSeries;
    bbUpperAreaSeriesRef.current = bbUpperArea;
    sma20LineSeriesRef.current = sma20Line;
    sma7LineSeriesRef.current = sma7Line;
    bbLowerLineSeriesRef.current = bbLowerLine;
    bbCloudPrimitiveRef.current = bbCloud;
    sarPrimitiveRef.current = sarPrimitive;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.applyOptions({ width, height });
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      priceLinesRef.current = [];
      chart.remove();
      chartRef.current = null;
      barSeriesRef.current = null;
    };
  }, [category]);

  // 2. Populate Black OHLC Bars, BB + M7/M20, SAR Wilder AT.S, and Unpierced Proximate Jack/Oggy
  const matchedLabelsKey = (matchedBaselineLabels ?? []).join('|');
  useEffect(() => {
    const chart = chartRef.current;
    const barSeries = barSeriesRef.current;
    const bbUpper = bbUpperAreaSeriesRef.current;
    const sma20Line = sma20LineSeriesRef.current;
    const sma7Line = sma7LineSeriesRef.current;
    const bbLower = bbLowerLineSeriesRef.current;
    const bbCloud = bbCloudPrimitiveRef.current;
    const sarPrimitive = sarPrimitiveRef.current;

    if (
      !chart ||
      !barSeries ||
      !bbUpper ||
      !sma20Line ||
      !sma7Line ||
      !bbLower
    ) {
      return;
    }

    // Black OHLC Bars
    barSeries.setData(
      data.bars.map((b) => ({
        time: b.time as Time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );

    // Bollinger Bands + M20 + M7 colored Green (#16a34a) or Red (#dc2626).
    // NOTE: Lightweight Charts strokes segment (i -> i+1) using items[i]'s color,
    // so items[i] MUST carry the slope color of (i -> i+1) (stored on arr[i+1]).
    if (preferences.showBollinger && data.bollingerBands.length > 0) {
      bbUpper.setData(
        data.bollingerBands.map((pt, i, arr) => {
          const isGreenSeg = i + 1 < arr.length ? arr[i + 1].upperGreen : pt.upperGreen;
          return {
            time: pt.time as Time,
            value: pt.upper,
            lineColor: isGreenSeg ? '#16a34a' : '#dc2626',
          };
        })
      );
      sma20Line.setData(
        data.sma20.map((pt, i, arr) => {
          const isGreenSeg = i + 1 < arr.length ? arr[i + 1].isGreen : pt.isGreen;
          return {
            time: pt.time as Time,
            value: pt.value,
            color: isGreenSeg ? '#16a34a' : '#dc2626',
          };
        })
      );
      sma7Line.setData(
        data.sma7.map((pt, i, arr) => {
          const isGreenSeg = i + 1 < arr.length ? arr[i + 1].isGreen : pt.isGreen;
          return {
            time: pt.time as Time,
            value: pt.value,
            color: isGreenSeg ? '#16a34a' : '#dc2626',
          };
        })
      );
      bbLower.setData(
        data.bollingerBands.map((pt, i, arr) => {
          const isGreenSeg = i + 1 < arr.length ? arr[i + 1].lowerGreen : pt.lowerGreen;
          return {
            time: pt.time as Time,
            value: pt.lower,
            color: isGreenSeg ? '#16a34a' : '#dc2626',
          };
        })
      );
      bbCloud?.setData(data.bollingerBands, true);
    } else {
      bbUpper.setData([]);
      sma20Line.setData([]);
      sma7Line.setData([]);
      bbLower.setData([]);
      bbCloud?.setData([], false);
    }

    // Clear previous Jack/Oggy Y-axis price labels
    for (const pl of priceLinesRef.current) {
      try {
        barSeries.removePriceLine(pl);
      } catch {
        // Ignore stale line
      }
    }
    priceLinesRef.current = [];

    // Vertical grey dashed origin markers at Jack (t-20) and Oggy (t-7)
    const originTimes: Array<{ time: string; tag: string }> = [];
    if (preferences.showJack && data.bars.length > 20) {
      originTimes.push({
        time: data.bars[data.bars.length - 1 - 20].time,
        tag: 'J-20',
      });
    }
    if (preferences.showOggy && data.bars.length > 7) {
      originTimes.push({
        time: data.bars[data.bars.length - 1 - 7].time,
        tag: 'O-7',
      });
    }

    // Active UNBROKEN proximate (or screener-matched) Jack (Green/Red) & Oggy (BLUE) horizontal rays
    const activeBaselines: ATSBaseline[] = [];
    const matchedLabelSet = new Set(
      matchedLabelsKey ? matchedLabelsKey.split('|') : []
    );
    const isBrokenByLivePrice = (line: ATSBaseline) =>
      line.isPierced ||
      (line.polarity === 'GREEN' && line.price > livePrice) ||
      (line.polarity === 'RED' && line.price < livePrice);

    const isWithin1Pct = (line: ATSBaseline) =>
      livePrice > 0 && Math.abs(line.price - livePrice) / livePrice <= 0.01;

    const shouldDisplayBaseline = (line: ATSBaseline) => {
      // Never hide Jack/Oggy lines within 1% of live price (even if pierced) or matched by the active setup
      if (isWithin1Pct(line) || matchedLabelSet.has(line.label)) {
        return true;
      }
      return line.shouldPlotOnChart && !isBrokenByLivePrice(line);
    };

    if (preferences.showJack) {
      const jackEntries = [
        data.Jack.Jack_Minus1,
        data.Jack.Jack_0,
        data.Jack.Jack_Plus1,
      ];
      for (const line of jackEntries) {
        if (!line || !shouldDisplayBaseline(line)) {
          continue;
        }
        activeBaselines.push(line);
        const jackColor = line.price <= livePrice ? '#16a34a' : '#dc2626';

        const created = barSeries.createPriceLine({
          price: line.price,
          color: jackColor,
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          lineVisible: false,
          axisLabelVisible: true,
          title: JACK_SHORT_NAMES[line.key] || line.key,
        });
        priceLinesRef.current.push(created);
      }
    }

    if (preferences.showOggy) {
      const oggyEntries = [
        data.Oggy.Oggy_Minus1,
        data.Oggy.Oggy_0,
        data.Oggy.Oggy_Plus1,
      ];
      for (const line of oggyEntries) {
        if (!line || !shouldDisplayBaseline(line)) {
          continue;
        }
        activeBaselines.push(line);
        // Strict visual rule: ALL Oggy lines (-1, 0, +1) MUST be rendered in BLUE
        const oggyBlue = '#2563eb';

        const created = barSeries.createPriceLine({
          price: line.price,
          color: oggyBlue,
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          lineVisible: false,
          axisLabelVisible: true,
          title: OGGY_SHORT_NAMES[line.key] || line.key,
        });
        priceLinesRef.current.push(created);
      }
    }

    // SAR Wilder AT.S + Vertical Grey Origin Lines + Horizontal Polarity Rays + Setup 1234 ("2 billes noires")
    const lastBarTime =
      data.bars.length > 0 ? data.bars[data.bars.length - 1].time : null;
    sarPrimitive?.setData({
      bars: data.bars,
      sarPoints: data.parabolicSAR,
      showSAR: preferences.showSAR,
      originTimes,
      activeBaselines,
      setup1234: data.setup1234,
      latestBarTime: lastBarTime,
      showSetupOverlay: preferences.showDidi,
    });

    // Default Viewport: Strictly Last 25 Periods (-25 barres par défaut), zoomable in/out
    const totalBars = data.bars.length;
    if (totalBars > 0) {
      const defaultPeriods = 25;
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, totalBars - defaultPeriods),
        to: totalBars + 3.5,
      });
    }
  }, [
    data,
    livePrice,
    matchedLabelsKey,
    preferences.showBollinger,
    preferences.showSAR,
    preferences.showJack,
    preferences.showOggy,
    preferences.showDidi,
  ]);

  // 3. TradingView-style 2D (Time + Price) Crosshair Synchronization across D, W, M, 12M, 6M, 3M
  useEffect(() => {
    const chart = chartRef.current;
    const barSeries = barSeriesRef.current;
    if (!chart || !barSeries) return;

    const barMap = new Map<string, OHLCVBar>();
    for (const b of data.bars) {
      barMap.set(b.time, b);
    }

    const normalizeChartTime = (t: Time | undefined): string | null => {
      if (!t) return null;
      if (typeof t === 'string') return t;
      if (typeof t === 'number') {
        return new Date(t * 1000).toISOString().slice(0, 10);
      }
      if (
        typeof t === 'object' &&
        'year' in t &&
        'month' in t &&
        'day' in t
      ) {
        const mm = String(t.month).padStart(2, '0');
        const dd = String(t.day).padStart(2, '0');
        return `${t.year}-${mm}-${dd}`;
      }
      return null;
    };

    const handleCrosshairMove = (param: {
      time?: Time;
      point?: { x: number; y: number };
    }) => {
      if (isProgrammaticSyncRef.current) return;

      if (!param.point || param.point.x < 0 || param.point.y < 0) {
        setHudBar(data.bars.length > 0 ? data.bars[data.bars.length - 1] : null);
        if (preferences.syncCrosshair && syncBus) {
          syncBus.emit(data.timeframe, null, null);
        }
        return;
      }

      const rawPrice = barSeries.coordinateToPrice(param.point.y);
      const hoveredPrice =
        rawPrice !== null && Number.isFinite(Number(rawPrice))
          ? Number(rawPrice)
          : null;

      let dateStr = normalizeChartTime(param.time);
      let matched: OHLCVBar | undefined = dateStr
        ? barMap.get(dateStr)
        : undefined;

      // If cursor is in the empty right margin past the last bar, map to the nearest bar
      if (!matched && data.bars.length > 0) {
        const logical = chart.timeScale().coordinateToLogical(param.point.x);
        if (logical !== null && Number.isFinite(logical)) {
          const clampedIdx = Math.max(
            0,
            Math.min(data.bars.length - 1, Math.round(logical))
          );
          matched = data.bars[clampedIdx];
          dateStr = matched.time;
        }
      }

      if (matched) {
        setHudBar(matched);
      }

      if (preferences.syncCrosshair && syncBus && dateStr) {
        const broadcastDate = matched ? matched.periodEnd : dateStr;
        syncBus.emit(data.timeframe, broadcastDate, hoveredPrice);
      }
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    let unregisterBus: (() => void) | undefined;
    if (syncBus) {
      unregisterBus = syncBus.register(
        data.timeframe,
        ({ hoveredDate, hoveredPrice }) => {
          if (!preferences.syncCrosshair) return;

          isProgrammaticSyncRef.current = true;
          try {
            if (!hoveredDate) {
              chart.clearCrosshairPosition();
              setHudBar(
                data.bars.length > 0 ? data.bars[data.bars.length - 1] : null
              );
              return;
            }

            const targetBar = findCorrespondingBarForDate(
              hoveredDate,
              data.timeframe,
              data.bars
            );
            if (targetBar) {
              const targetPrice =
                hoveredPrice !== null && Number.isFinite(hoveredPrice)
                  ? hoveredPrice
                  : targetBar.close;
              chart.setCrosshairPosition(
                targetPrice,
                targetBar.time as Time,
                barSeries
              );
              setHudBar(targetBar);
            }
          } finally {
            isProgrammaticSyncRef.current = false;
          }
        }
      );
    }

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      unregisterBus?.();
    };
  }, [category, data.bars, data.timeframe, preferences.syncCrosshair, syncBus]);

  const unpiercedLines = flattenTimeframeBaselines(
    data.Jack,
    data.Oggy,
    true
  ).filter((l) =>
    l.polarity === 'GREEN' ? l.price <= livePrice : l.price >= livePrice
  );
  const jackGreenCount = unpiercedLines.filter(
    (l) => l.family === 'Jack' && l.polarity === 'GREEN'
  ).length;
  const jackRedCount = unpiercedLines.filter(
    (l) => l.family === 'Jack' && l.polarity === 'RED'
  ).length;
  const oggyBlueCount = unpiercedLines.filter(
    (l) => l.family === 'Oggy'
  ).length;

  const resolvePointFromPointer = (
    clientX: number,
    clientY: number
  ): MeasureAnchorPoint | null => {
    const container = containerRef.current;
    const chart = chartRef.current;
    const barSeries = barSeriesRef.current;
    if (!container || !chart || !barSeries || data.bars.length === 0) return null;

    const rect = container.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));

    const rawPrice = barSeries.coordinateToPrice(y);
    if (rawPrice === null || !Number.isFinite(Number(rawPrice))) return null;

    const rawLogical = chart.timeScale().coordinateToLogical(x);
    const logicalIdx =
      rawLogical !== null && Number.isFinite(rawLogical)
        ? Math.round(rawLogical)
        : data.bars.length - 1;
    const clampedIdx = Math.max(0, Math.min(data.bars.length - 1, logicalIdx));
    const bar = data.bars[clampedIdx];

    return {
      price: Number(rawPrice),
      logicalIdx,
      date: bar ? bar.periodEnd || bar.time : null,
      rawX: x,
      rawY: y,
    };
  };

  const handleMeasurePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const wantsMeasure =
      measureMode || e.shiftKey || (measure !== null && !measure.locked);
    if (!wantsMeasure) {
      if (measure?.locked) {
        setMeasure(null);
      }
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const pt = resolvePointFromPointer(e.clientX, e.clientY);
    if (!pt) return;

    pointerDownPosRef.current = { x: pt.rawX, y: pt.rawY };

    if (measure && !measure.locked) {
      setMeasure({ start: measure.start, end: pt, locked: true });
    } else {
      setMeasure({ start: pt, end: pt, locked: false });
    }
  };

  const handleMeasurePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!measure || measure.locked) return;
    const pt = resolvePointFromPointer(e.clientX, e.clientY);
    if (!pt) return;
    setMeasure((prev) => (prev && !prev.locked ? { ...prev, end: pt } : prev));
  };

  const handleMeasurePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!measure || measure.locked || !pointerDownPosRef.current) return;
    const pt = resolvePointFromPointer(e.clientX, e.clientY);
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (!pt) return;

    const dist = Math.hypot(pt.rawX - down.x, pt.rawY - down.y);
    if (dist > 10) {
      setMeasure({ start: measure.start, end: pt, locked: true });
    }
  };

  const projectedMeasure = (() => {
    if (!measure) return null;
    const chart = chartRef.current;
    const barSeries = barSeriesRef.current;
    const container = containerRef.current;
    if (!chart || !barSeries || !container) return null;

    const x1Raw = chart
      .timeScale()
      .logicalToCoordinate(measure.start.logicalIdx as unknown as never);
    const x2Raw = chart
      .timeScale()
      .logicalToCoordinate(measure.end.logicalIdx as unknown as never);
    const y1Raw = barSeries.priceToCoordinate(measure.start.price);
    const y2Raw = barSeries.priceToCoordinate(measure.end.price);

    const x1 = x1Raw !== null ? Number(x1Raw) : measure.start.rawX;
    const x2 = x2Raw !== null ? Number(x2Raw) : measure.end.rawX;
    const y1 = y1Raw !== null ? Number(y1Raw) : measure.start.rawY;
    const y2 = y2Raw !== null ? Number(y2Raw) : measure.end.rawY;

    const deltaPrice = measure.end.price - measure.start.price;
    const deltaPct =
      measure.start.price !== 0
        ? (deltaPrice / Math.abs(measure.start.price)) * 100
        : 0;
    const barsCount = Math.abs(measure.end.logicalIdx - measure.start.logicalIdx);
    const duration = formatMeasureDuration(measure.start.date, measure.end.date);
    const isUp = deltaPrice >= 0;

    return {
      x1,
      y1,
      x2,
      y2,
      left: Math.min(x1, x2),
      top: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
      deltaPrice,
      deltaPct,
      barsCount,
      duration,
      isUp,
      startPrice: measure.start.price,
      endPrice: measure.end.price,
      containerWidth: container.clientWidth,
      containerHeight: container.clientHeight,
      locked: measure.locked,
    };
  })();

  return (
    <div
      className={cn(
        'sb-chart-pane flex flex-col rounded-xl border bg-white dark:bg-[#0b0e14] overflow-hidden transition-all shadow-sm dark:shadow-[0_8px_24px_rgba(0,0,0,0.45)]',
        wallHighlightType === 'RESISTANCE'
          ? 'border-rose-400 ring-1 ring-rose-300 dark:border-rose-500/80 dark:ring-rose-500/40 dark:shadow-[0_0_18px_rgba(244,63,94,0.2)]'
          : isHighlightedWallTimeframe || wallHighlightType === 'SUPPORT'
          ? 'border-emerald-500 ring-1 ring-emerald-300 dark:border-emerald-400/80 dark:ring-emerald-400/40 dark:shadow-[0_0_18px_rgba(16,185,129,0.2)]'
          : 'border-slate-200 dark:border-zinc-800'
      )}
    >
      {/* Compact Timeframe Header + Setup 1-2-3-4 Status */}
      <div className="sb-chart-header flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-zinc-800 dark:bg-[#0f131d]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex h-5 items-center rounded bg-amber-500 px-1.5 font-mono text-xs font-black text-black">
            {data.timeframe}
          </span>
          <span className="font-mono text-xs font-semibold text-slate-700 dark:text-zinc-300 hidden sm:inline">
            {TIMEFRAME_LABELS[data.timeframe]}
          </span>

          {data.setup1234.status !== 'NONE' && (() => {
            const stepNum: 1 | 2 | 3 | 4 =
              data.setup1234.stepNumber ??
              (data.setup1234.status === 'CANDIDATE'
                ? 1
                : data.setup1234.tp2Hit
                ? 4
                : data.setup1234.tp1Hit
                ? 3
                : 2);
            const sideTag = data.setup1234.isBull ? 'BUY' : 'SELL';
            const stepChain =
              stepNum === 1
                ? '1-2'
                : stepNum === 2
                ? '1-2→3'
                : stepNum === 3
                ? '1-2→3·M7'
                : '1-2→3→4';
            return (
              <Badge
                variant={
                  stepNum === 1
                    ? 'amber'
                    : data.setup1234.isBull
                    ? 'support'
                    : 'resistance'
                }
                className="text-[10px] py-0 px-1.5 font-mono font-bold"
              >
                STEP {stepChain} · {sideTag}
              </Badge>
            );
          })()}

          {wallHighlightType && (
            <Badge
              variant={
                wallHighlightType === 'RESISTANCE' ? 'resistance' : 'support'
              }
              title={`Higher-timeframe ${
                wallHighlightType === 'RESISTANCE' ? 'Resistance' : 'Support'
              } wall backing an active Step 1-2 setup`}
              className="text-[10px] py-0 px-1.5 font-mono font-bold"
            >
              S1-2 · {wallHighlightType === 'RESISTANCE' ? 'RES' : 'SUP'}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[11px] font-mono">
          <span
            className="text-emerald-700 dark:text-emerald-400 font-bold"
            title="Unbroken Green Jack Supports"
          >
            {jackGreenCount}JG
          </span>
          <span className="text-slate-400 dark:text-zinc-600">/</span>
          <span
            className="text-rose-700 dark:text-rose-400 font-bold"
            title="Unbroken Red Jack Resistances"
          >
            {jackRedCount}JR
          </span>
          <span className="text-slate-400 dark:text-zinc-600">/</span>
          <span
            className="text-blue-600 dark:text-blue-400 font-bold"
            title="Unbroken Blue Oggy Lines"
          >
            {oggyBlueCount}OB
          </span>
          {onExpand && (
            <button
              type="button"
              onClick={onExpand}
              className="ml-1.5 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 hover:border-amber-500 hover:text-amber-700 dark:border-zinc-700 dark:bg-[#141a28] dark:text-zinc-200 dark:hover:border-amber-500/60 dark:hover:text-amber-300"
              title={isExpanded ? 'Grille 6 graphiques' : 'Agrandir'}
            >
              {isExpanded ? 'Grille' : 'Focus'}
            </button>
          )}
        </div>
      </div>

      {/* Synchronized OHLC + M7/M20 HUD Bar */}
      <div className="sb-chart-hud flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-b border-slate-100 bg-white px-3 py-1 text-[11px] font-mono text-slate-500 dark:border-zinc-800/90 dark:bg-[#0a0d14] dark:text-zinc-400">
        <div className="flex items-center gap-2 truncate">
          <span className="text-amber-700 dark:text-amber-300 font-bold">
            {hudBar ? hudBar.bucketKey : '—'}
          </span>
          {hudBar && (
            <>
              <span>
                O:
                <span className="text-slate-800 dark:text-zinc-200 ml-0.5">
                  {formatPrice(hudBar.open, category)}
                </span>
              </span>
              <span>
                H:
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold ml-0.5">
                  {formatPrice(hudBar.high, category)}
                </span>
              </span>
              <span>
                L:
                <span className="text-rose-700 dark:text-rose-400 font-semibold ml-0.5">
                  {formatPrice(hudBar.low, category)}
                </span>
              </span>
              <span>
                C:
                <span className="text-slate-950 dark:text-white font-bold ml-0.5">
                  {formatPrice(hudBar.close, category)}
                </span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10px] font-bold">
          {data.latestSMA7 && (
            <span
              className={cn(
                data.latestSMA7.isGreen
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-700 dark:text-rose-400'
              )}
            >
              M7:{formatPrice(data.latestSMA7.value, category)}
            </span>
          )}
          {data.latestSMA20 && (
            <span
              className={cn(
                data.latestSMA20.isGreen
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-700 dark:text-rose-400'
              )}
            >
              M20:{formatPrice(data.latestSMA20.value, category)}
            </span>
          )}
        </div>
      </div>

      {/* TradingView Lightweight Chart Canvas + Measure Ruler Overlay */}
      <div
        className={cn(
          'sb-chart-canvas relative w-full flex-1 bg-white select-none',
          isExpanded ? 'min-h-[540px]' : 'min-h-[265px]',
          measureMode && 'cursor-crosshair'
        )}
        onPointerDownCapture={(e) => {
          if (measureMode || e.shiftKey || (measure !== null && !measure.locked)) {
            handleMeasurePointerDown(e);
          } else if (measure?.locked) {
            setMeasure(null);
          }
        }}
        onPointerMove={handleMeasurePointerMove}
        onPointerUp={handleMeasurePointerUp}
      >
        <div ref={containerRef} className="absolute inset-0" />

        {/* TradingView-style Measure (Ruler) Shaded Box, Arrows & Floating Readout Pill */}
        {projectedMeasure && (
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            <svg className="w-full h-full">
              <rect
                x={projectedMeasure.left}
                y={projectedMeasure.top}
                width={Math.max(1, projectedMeasure.width)}
                height={Math.max(1, projectedMeasure.height)}
                fill={
                  projectedMeasure.isUp
                    ? 'rgba(37, 99, 235, 0.16)'
                    : 'rgba(220, 38, 38, 0.16)'
                }
                stroke={projectedMeasure.isUp ? '#2563eb' : '#dc2626'}
                strokeWidth={1}
                strokeOpacity={0.75}
              />

              {projectedMeasure.height > 6 && (
                <g
                  stroke={projectedMeasure.isUp ? '#2563eb' : '#dc2626'}
                  strokeWidth={1.25}
                >
                  <line
                    x1={(projectedMeasure.x1 + projectedMeasure.x2) / 2}
                    y1={projectedMeasure.y1}
                    x2={(projectedMeasure.x1 + projectedMeasure.x2) / 2}
                    y2={projectedMeasure.y2}
                  />
                  {projectedMeasure.y2 < projectedMeasure.y1 ? (
                    <polyline
                      fill="none"
                      points={`${(projectedMeasure.x1 + projectedMeasure.x2) / 2 - 4},${projectedMeasure.y2 + 5} ${(projectedMeasure.x1 + projectedMeasure.x2) / 2},${projectedMeasure.y2} ${(projectedMeasure.x1 + projectedMeasure.x2) / 2 + 4},${projectedMeasure.y2 + 5}`}
                    />
                  ) : (
                    <polyline
                      fill="none"
                      points={`${(projectedMeasure.x1 + projectedMeasure.x2) / 2 - 4},${projectedMeasure.y2 - 5} ${(projectedMeasure.x1 + projectedMeasure.x2) / 2},${projectedMeasure.y2} ${(projectedMeasure.x1 + projectedMeasure.x2) / 2 + 4},${projectedMeasure.y2 - 5}`}
                    />
                  )}
                </g>
              )}

              {projectedMeasure.width > 6 && (
                <g
                  stroke={projectedMeasure.isUp ? '#2563eb' : '#dc2626'}
                  strokeWidth={1.25}
                >
                  <line
                    x1={projectedMeasure.x1}
                    y1={(projectedMeasure.y1 + projectedMeasure.y2) / 2}
                    x2={projectedMeasure.x2}
                    y2={(projectedMeasure.y1 + projectedMeasure.y2) / 2}
                  />
                  {projectedMeasure.x2 >= projectedMeasure.x1 ? (
                    <polyline
                      fill="none"
                      points={`${projectedMeasure.x2 - 5},${(projectedMeasure.y1 + projectedMeasure.y2) / 2 - 4} ${projectedMeasure.x2},${(projectedMeasure.y1 + projectedMeasure.y2) / 2} ${projectedMeasure.x2 - 5},${(projectedMeasure.y1 + projectedMeasure.y2) / 2 + 4}`}
                    />
                  ) : (
                    <polyline
                      fill="none"
                      points={`${projectedMeasure.x2 + 5},${(projectedMeasure.y1 + projectedMeasure.y2) / 2 - 4} ${projectedMeasure.x2},${(projectedMeasure.y1 + projectedMeasure.y2) / 2} ${projectedMeasure.x2 + 5},${(projectedMeasure.y1 + projectedMeasure.y2) / 2 + 4}`}
                    />
                  )}
                </g>
              )}

              <circle
                cx={projectedMeasure.x1}
                cy={projectedMeasure.y1}
                r={3}
                fill="#ffffff"
                stroke={projectedMeasure.isUp ? '#2563eb' : '#dc2626'}
                strokeWidth={1.5}
              />
              <circle
                cx={projectedMeasure.x2}
                cy={projectedMeasure.y2}
                r={3}
                fill={projectedMeasure.isUp ? '#2563eb' : '#dc2626'}
                stroke="#ffffff"
                strokeWidth={1.2}
              />
            </svg>

            <div
              style={{
                left: Math.max(
                  8,
                  Math.min(
                    Math.max(8, projectedMeasure.containerWidth - 175),
                    (projectedMeasure.x1 + projectedMeasure.x2) / 2 - 80
                  )
                ),
                top:
                  projectedMeasure.top > 56
                    ? projectedMeasure.top - 52
                    : Math.min(
                        Math.max(8, projectedMeasure.containerHeight - 54),
                        projectedMeasure.top + projectedMeasure.height + 6
                      ),
              }}
              className={cn(
                'absolute rounded-md px-2.5 py-1.5 text-center font-mono text-[11px] leading-tight text-white shadow-md whitespace-nowrap',
                projectedMeasure.isUp ? 'bg-blue-600/95' : 'bg-rose-600/95'
              )}
            >
              <div className="font-bold">
                {projectedMeasure.deltaPrice >= 0 ? '+' : '-'}
                {Math.abs(projectedMeasure.deltaPrice).toLocaleString('en-US', {
                  minimumFractionDigits:
                    category === 'forex'
                      ? projectedMeasure.startPrice >= 50
                        ? 3
                        : 5
                      : projectedMeasure.startPrice < 1
                      ? 5
                      : projectedMeasure.startPrice < 10
                      ? 4
                      : 2,
                  maximumFractionDigits:
                    category === 'forex'
                      ? projectedMeasure.startPrice >= 50
                        ? 3
                        : 5
                      : projectedMeasure.startPrice < 1
                      ? 5
                      : projectedMeasure.startPrice < 10
                      ? 4
                      : 2,
                })}{' '}
                ({projectedMeasure.deltaPct >= 0 ? '+' : ''}
                {projectedMeasure.deltaPct.toFixed(2)}%)
              </div>
              <div className="text-[10px] opacity-90">
                {projectedMeasure.barsCount}{' '}
                {projectedMeasure.barsCount === 1 ? 'bar' : 'bars'}
                {projectedMeasure.duration
                  ? `, ${projectedMeasure.duration}`
                  : ''}
              </div>
              <div className="text-[9px] opacity-80">
                {formatPrice(projectedMeasure.startPrice, category)} →{' '}
                {formatPrice(projectedMeasure.endPrice, category)}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
