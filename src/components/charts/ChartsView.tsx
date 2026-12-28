'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Crosshair,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  Ruler,
  Search,
  ShieldAlert,
  Sparkles,
  Target,
} from 'lucide-react';
import { ATSChart } from '@/components/charts/ATSChart';
import { CompanyOverviewSection } from '@/components/charts/CompanyOverviewSection';
import { CrosshairSyncBus } from '@/components/charts/crosshairSyncBus';
import { triggerGlobalAssetLookup } from '@/components/search/GlobalAssetLookup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isAnyStepState } from '@/lib/atsScreener';
import { cn, computeDidiToM20Metrics, formatPrice } from '@/lib/utils';
import { useATSStore } from '@/store/useATSStore';
import {
  ALL_TIMEFRAMES,
  type AssetCategory,
  type ATSBaseline,
  type AtsState,
  type MTFAssetPayload,
  type Timeframe,
} from '@/types/ats';

/**
 * Responsive 6-Pane Chart Grid Order:
 * - Mobile / Tablet (< xl): chronological D, W, M, 3M, 6M, 12M
 * - Desktop 3-column (xl+): Top row D, W, M / Bottom row inverted 12M, 6M, 3M
 */
const DESKTOP_GRID_ORDER_CLASS: Record<Timeframe, string> = {
  D: 'xl:order-1',
  W: 'xl:order-2',
  M: 'xl:order-3',
  '12M': 'xl:order-4',
  '6M': 'xl:order-5',
  '3M': 'xl:order-6',
};

interface ChartsViewProps {
  onBackToScreener: () => void;
  onChangeTicker: (symbol: string, category: AssetCategory) => void;
}

/**
 * Strict Rendering Rule:
 * - Hide Pierced Lines: if pierced or Green support > livePrice or Red resistance < livePrice, remove from UI ("—").
 * - Oggy lines render in BLUE; Jack lines retain Green=Support / Red=Resistance.
 */
function renderBaselineCell(
  line: ATSBaseline | null,
  category: AssetCategory,
  livePrice: number
) {
  if (
    !line ||
    line.isPierced ||
    (line.polarity === 'GREEN' && line.price > livePrice) ||
    (line.polarity === 'RED' && line.price < livePrice)
  ) {
    return (
      <span className="text-slate-300 dark:text-zinc-600 text-xs font-mono">
        —
      </span>
    );
  }

  const colorClass =
    line.family === 'Oggy'
      ? 'text-blue-600 dark:text-blue-400'
      : line.polarity === 'GREEN'
      ? 'text-emerald-700 dark:text-emerald-400'
      : 'text-rose-700 dark:text-rose-400';

  return (
    <div className="font-mono text-xs">
      <span className={cn('font-bold', colorClass)}>
        {formatPrice(line.price, category)}
      </span>
      <span className="ml-1.5 text-[10px] text-slate-500 dark:text-zinc-400">
        ({line.distancePct >= 0 ? '+' : ''}
        {line.distancePct.toFixed(1)}%)
      </span>
    </div>
  );
}

const TF_SORT_RANK: Record<Timeframe, number> = {
  '12M': 6,
  '6M': 5,
  '3M': 4,
  M: 3,
  W: 2,
  D: 1,
};

function stateBadgeVariant(
  state: AtsState,
  setupSide: 'BUY' | 'SELL' | 'NONE'
): 'support' | 'resistance' | 'amber' | 'sky' | 'default' | 'outline' {
  if (state === 'STEP 2: REVERSAL CONFIRMED') {
    return setupSide === 'SELL' ? 'resistance' : 'support';
  }
  if (state === 'STEP 1: THE WALL') {
    return 'amber';
  }
  if (state === 'STEP 3: TP1 (M7) HIT') {
    return 'sky';
  }
  if (state === 'STEP 4: TP2 (M20) HIT') {
    return 'default';
  }
  if (state === 'INVALIDATED') {
    return 'resistance';
  }
  return 'outline';
}

export const ChartsView: React.FC<ChartsViewProps> = ({
  onBackToScreener,
  onChangeTicker,
}) => {
  const {
    selectedAsset,
    uiPreferences,
    toggleUIPreference,
    screenerResults,
    snapshotCache,
  } = useATSStore();

  const snapshotEntry = useMemo(() => {
    const rows = snapshotCache[selectedAsset.category]?.results ?? [];
    const idx = rows.findIndex(
      (r) =>
        r.symbol === selectedAsset.symbol ||
        r.displaySymbol === selectedAsset.symbol
    );
    if (idx < 0) return null;
    const row = rows[idx];
    const rank = isAnyStepState(row.atsState) ? idx + 1 : null;
    return { row, rank };
  }, [selectedAsset.category, selectedAsset.symbol, snapshotCache]);

  const liveListRank = useMemo(() => {
    const rows = screenerResults[selectedAsset.category] ?? [];
    const idx = rows.findIndex(
      (r) =>
        r.symbol === selectedAsset.symbol ||
        r.displaySymbol === selectedAsset.symbol
    );
    if (idx < 0) return null;
    return isAnyStepState(rows[idx].atsState) ? idx + 1 : null;
  }, [screenerResults, selectedAsset.category, selectedAsset.symbol]);

  const snapshotDateShort = useMemo(() => {
    const iso = snapshotCache[selectedAsset.category]?.scannedAt;
    if (!iso) return null;
    try {
      return new Date(iso).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return null;
    }
  }, [snapshotCache, selectedAsset.category]);

  const snapshotScannedLabel = useMemo(() => {
    const iso = snapshotCache[selectedAsset.category]?.scannedAt;
    if (!iso) return null;
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return null;
    }
  }, [snapshotCache, selectedAsset.category]);

  const [payload, setPayload] = useState<MTFAssetPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [focusedTf, setFocusedTf] = useState<Timeframe | null>(null);
  const [selectedExecTf, setSelectedExecTf] = useState<Timeframe | null>(null);
  const [measureMode, setMeasureMode] = useState<boolean>(false);

  useEffect(() => {
    setSelectedExecTf(null);
  }, [payload?.symbol]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMeasureMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const syncBus = useMemo(() => new CrosshairSyncBus(), []);

  const fetchAssetMTF = useCallback(
    async (symbol: string, category: AssetCategory) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ symbol, category });
        const res = await fetch(`/api/market?${qs.toString()}`);
        const json = await res.json();

        if (!res.ok) {
          throw new Error(
            json?.error || `Failed to load ${symbol} (${res.status})`
          );
        }

        const loaded = json as MTFAssetPayload;
        setPayload(loaded);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to fetch MTF chart data'
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void fetchAssetMTF(selectedAsset.symbol, selectedAsset.category);
  }, [fetchAssetMTF, selectedAsset.category, selectedAsset.symbol]);

  const wallTypeByTf = useMemo(() => {
    const map = new Map<Timeframe, 'SUPPORT' | 'RESISTANCE'>();
    if (!payload) return map;
    const activeSideType =
      payload.screener.setupSide === 'SELL' ? 'RESISTANCE' : 'SUPPORT';
    for (const m of payload.screener.matchedHtfLevels || []) {
      map.set(m.timeframe, activeSideType);
    }
    for (const l of payload.screener.confluentWallLines) {
      if (!map.has(l.timeframe)) map.set(l.timeframe, 'SUPPORT');
    }
    for (const l of payload.screener.confluentResistanceLines) {
      if (!map.has(l.timeframe) || payload.screener.direction === 'SHORT') {
        map.set(l.timeframe, 'RESISTANCE');
      }
    }
    return map;
  }, [payload]);

  const isShortSetup = payload?.screener.direction === 'SHORT';
  const isActiveSetup =
    payload !== null && isAnyStepState(payload.screener.atsState);

  // Sort Backing Higher-Timeframe S/R levels strictly by Timeframe (12M -> D), then closest distance %
  const groupedHtfLevels = useMemo(() => {
    if (!payload?.screener.matchedHtfLevels?.length) return [];
    const livePx = payload.livePrice;

    const enriched = payload.screener.matchedHtfLevels.map((lvl) => {
      const signedPct =
        livePx > 0 ? ((lvl.price - livePx) / livePx) * 100 : lvl.distancePct;
      const absPct = Math.abs(signedPct);
      const shortLabel = lvl.label.startsWith(`${lvl.timeframe}-`)
        ? lvl.label.slice(lvl.timeframe.length + 1)
        : lvl.label;
      return { ...lvl, shortLabel, signedPct, absPct };
    });

    enriched.sort((a, b) => {
      const tfDiff = TF_SORT_RANK[b.timeframe] - TF_SORT_RANK[a.timeframe];
      if (tfDiff !== 0) return tfDiff;
      return a.absPct - b.absPct;
    });

    const groups: Array<{
      timeframe: Timeframe;
      levels: typeof enriched;
    }> = [];
    for (const item of enriched) {
      const last = groups[groups.length - 1];
      if (last && last.timeframe === item.timeframe) {
        last.levels.push(item);
      } else {
        groups.push({ timeframe: item.timeframe, levels: [item] });
      }
    }
    return groups;
  }, [payload]);

  return (
    <div className="space-y-4">
      {/* Simplified Hero Command Deck */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm dark:border-zinc-800/90 dark:bg-[#0b0e14]/95 dark:shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
        {/* Top Utility Row: Back to Screener | Snipe Asset + Refresh */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="outline" size="sm" onClick={onBackToScreener}>
            <ArrowLeft className="h-3.5 w-3.5" />
            Screener
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => triggerGlobalAssetLookup()}
            >
              <Search className="h-3.5 w-3.5" />
              Snipe Asset (⌘K)
            </Button>

            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() =>
                void fetchAssetMTF(selectedAsset.symbol, selectedAsset.category)
              }
            >
              <RefreshCw
                className={cn(
                  'h-3.5 w-3.5 text-amber-600 dark:text-amber-400',
                  loading && 'animate-spin'
                )}
              />
              Refresh
            </Button>
          </div>
        </div>

        {/* Hero Asset Identity: Prominent Stock Name, Ticker & Live Price */}
        {payload ? (
          <div className="flex flex-col gap-3 border-t border-slate-200/80 pt-3 dark:border-zinc-800/80 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className="font-mono text-3xl sm:text-4xl font-black tracking-tight text-slate-950 dark:text-white">
                  {payload.displaySymbol}
                </h1>
                <span className="text-xl sm:text-2xl font-bold text-slate-700 dark:text-zinc-200 leading-tight">
                  {payload.name}
                </span>
                <Badge
                  variant="outline"
                  className="font-mono text-[10px] uppercase align-middle"
                >
                  {payload.source}
                </Badge>
              </div>
            </div>

            <div className="flex items-baseline gap-2.5 font-mono shrink-0">
              <span className="text-2xl sm:text-3xl font-black text-amber-600 dark:text-amber-300">
                {formatPrice(payload.livePrice, payload.category)}
              </span>
              <span
                className={cn(
                  'rounded-md border px-2 py-0.5 text-sm font-extrabold',
                  payload.change24hPct >= 0
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-400'
                    : 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-400'
                )}
              >
                {payload.change24hPct >= 0 ? '+' : ''}
                {payload.change24hPct.toFixed(2)}%
              </span>
            </div>
          </div>
        ) : (
          <div className="border-t border-slate-200/80 pt-3 dark:border-zinc-800/80 font-mono text-base font-bold text-amber-600 dark:text-amber-400 animate-pulse">
            Loading {selectedAsset.symbol} MTF Matrix...
          </div>
        )}

        {/* Prominent 1-Glance Setup Logic & Rationale Card (Zero Duplication) */}
        {payload && (
          <div
            className={cn(
              'rounded-xl border-2 p-4 space-y-3.5 transition-colors',
              !isActiveSetup
                ? 'border-slate-200 bg-slate-50/90 dark:border-zinc-800 dark:bg-[#080a0f]'
                : payload.screener.setupSide === 'SELL'
                ? 'border-rose-300 bg-rose-50/45 dark:border-rose-500/50 dark:bg-rose-950/15'
                : 'border-emerald-300 bg-emerald-50/45 dark:border-emerald-500/50 dark:bg-emerald-950/15'
            )}
          >
            {/* Setup Header Strip: Side + Step + Trigger->HTF + Score */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-amber-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  Setup Logic &amp; Rationale
                </span>

                <Badge
                  variant={stateBadgeVariant(
                    payload.screener.atsState,
                    payload.screener.setupSide
                  )}
                  className="font-mono text-xs px-2.5 py-0.5 font-black"
                >
                  {payload.screener.setupSide !== 'NONE' && isActiveSetup
                    ? `${payload.screener.setupSide} · `
                    : ''}
                  {payload.screener.atsState}
                  {payload.screener.atsState === 'STEP 1: THE WALL'
                    ? ' (AGGRESSIVE)'
                    : payload.screener.atsState === 'STEP 2: REVERSAL CONFIRMED'
                    ? ' (CONSERVATIVE)'
                    : ''}
                </Badge>

                {isActiveSetup &&
                  payload.screener.bbExitTimeframe &&
                  payload.screener.highestHtfTimeframe && (
                    <span
                      className={cn(
                        'inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-xs font-extrabold',
                        isShortSetup
                          ? 'border-rose-400 bg-rose-600 text-white dark:border-rose-500/60 dark:bg-rose-500/25 dark:text-rose-200'
                          : 'border-emerald-500 bg-emerald-600 text-white dark:border-emerald-500/60 dark:bg-emerald-500/25 dark:text-emerald-200'
                      )}
                    >
                      {payload.screener.bbExitTimeframe} BB Exit →{' '}
                      {payload.screener.highestHtfTimeframe}{' '}
                      {isShortSetup ? 'RESISTANCE' : 'SUPPORT'}
                    </span>
                  )}
              </div>

              {((isActiveSetup && payload.screener.setupConfidenceScore > 0) ||
                (snapshotEntry &&
                  isAnyStepState(snapshotEntry.row.atsState))) && (
                <div className="flex flex-col items-end gap-1 font-mono">
                  {snapshotEntry &&
                    isAnyStepState(snapshotEntry.row.atsState) && (
                      <div
                        title={`Daily snapshot${
                          snapshotScannedLabel ? ` (${snapshotScannedLabel})` : ''
                        }: Rank ${
                          snapshotEntry.rank ? `#${snapshotEntry.rank}` : '—'
                        } · ${snapshotEntry.row.setupConfidenceScore}/100 at ${formatPrice(
                          snapshotEntry.row.livePrice,
                          payload.category
                        )}. Live quote is now ${formatPrice(
                          payload.livePrice,
                          payload.category
                        )}.`}
                        className="flex flex-wrap items-center justify-end gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400"
                      >
                        <span className="uppercase tracking-wider">
                          Snapshot{snapshotDateShort ? ` (${snapshotDateShort})` : ''}
                        </span>
                        {snapshotEntry.rank !== null && (
                          <span className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300">
                            #{snapshotEntry.rank}
                          </span>
                        )}
                        <span className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200">
                          {snapshotEntry.row.setupConfidenceScore} / 100
                        </span>
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                          @{' '}
                          {formatPrice(
                            snapshotEntry.row.livePrice,
                            payload.category
                          )}
                        </span>
                      </div>
                    )}

                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                      Live Conviction
                    </span>
                    {liveListRank !== null && (
                      <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                        #{liveListRank}
                      </span>
                    )}
                    {isActiveSetup &&
                    payload.screener.setupConfidenceScore > 0 ? (
                      <>
                        {snapshotEntry &&
                          isAnyStepState(snapshotEntry.row.atsState) &&
                          snapshotEntry.row.setupConfidenceScore !==
                            payload.screener.setupConfidenceScore && (() => {
                            const delta =
                              payload.screener.setupConfidenceScore -
                              snapshotEntry.row.setupConfidenceScore;
                            return (
                              <span
                                className={cn(
                                  'text-[11px] font-bold',
                                  delta > 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                )}
                              >
                                {delta > 0 ? `+${delta}` : delta}
                              </span>
                            );
                          })()}
                        <span
                          className={cn(
                            'inline-flex items-center rounded-md px-2.5 py-1 text-sm font-black',
                            payload.screener.setupConfidenceScore >= 75
                              ? 'bg-emerald-600 text-white dark:bg-emerald-400 dark:text-black'
                              : payload.screener.setupConfidenceScore >= 50
                              ? 'bg-amber-500 text-black'
                              : 'bg-slate-700 text-white dark:bg-zinc-700 dark:text-zinc-100'
                          )}
                        >
                          {payload.screener.setupConfidenceScore} / 100
                        </span>
                      </>
                    ) : (
                      <span className="inline-flex items-center rounded-md bg-slate-200 px-2.5 py-1 text-xs font-bold text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                        NO SETUP
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Plain-English 1-Glance Rationale */}
            <p className="text-sm sm:text-base font-medium leading-relaxed text-slate-800 dark:text-zinc-100">
              {isActiveSetup &&
              payload.screener.bbExitTimeframe &&
              payload.screener.highestHtfTimeframe ? (
                <>
                  Price exited the{' '}
                  <strong
                    className={
                      isShortSetup
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }
                  >
                    {isShortSetup ? 'Upper' : 'Lower'} Bollinger Band
                  </strong>{' '}
                  on the{' '}
                  <strong className="font-mono text-slate-950 dark:text-amber-300">
                    {payload.screener.bbExitTimeframe}
                  </strong>{' '}
                  chart directly into{' '}
                  <strong className="text-slate-950 dark:text-white">
                    {payload.screener.ClusterDensityCount} unbroken
                    higher-timeframe{' '}
                    {isShortSetup
                      ? payload.screener.ClusterDensityCount === 1
                        ? 'resistance'
                        : 'resistances'
                      : payload.screener.ClusterDensityCount === 1
                      ? 'support'
                      : 'supports'}
                  </strong>{' '}
                  reaching up to{' '}
                  <strong className="font-mono text-slate-950 dark:text-amber-300">
                    {payload.screener.highestHtfTimeframe}
                  </strong>
                  {payload.screener.scoreBreakdown &&
                  payload.screener.scoreBreakdown.distinctHtfCount > 1
                    ? ` across ${payload.screener.scoreBreakdown.distinctHtfCount} higher timeframes`
                    : ''}
                  .{' '}
                  {payload.screener.atsState === 'STEP 4: TP2 (M20) HIT'
                    ? 'Step 4 reached: full reversal hit TP2 (M20 / Bille 2).'
                    : payload.screener.atsState === 'STEP 3: TP1 (M7) HIT'
                    ? 'Step 3 reached: reversal hit TP1 (M7 / Bille 1); TP2 (M20) still ahead.'
                    : payload.screener.atsState === 'STEP 2: REVERSAL CONFIRMED'
                    ? 'Step 2 reversal is confirmed while TP1 remains open.'
                    : 'Price is currently testing the wall (Step 1 aggressive zone).'}
                </>
              ) : (
                <>
                  No active BB-Exit + HTF S/R setup on this ticker. Waiting for
                  price to exit a Lower or Upper Bollinger Band (D–6M) into an
                  unbroken higher-timeframe Support or Resistance (BB, SAR, MM7,
                  MM20, Jack, or Oggy).
                </>
              )}
            </p>

            {/* 3 Clean Non-Redundant Setup Component Blocks */}
            {isActiveSetup && (
              <div className="grid grid-cols-1 gap-3 pt-1 lg:grid-cols-12">
                {/* 1. Backing Higher-Timeframe (HTF) S/R Wall — Sorted by Timeframe, then closest distance % */}
                <div className="lg:col-span-5 rounded-lg border border-slate-200 bg-white/90 p-3 dark:border-zinc-800 dark:bg-[#10141f]">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-1 font-mono text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
                    <span>
                      Backing Higher-TF {isShortSetup ? 'Resistances' : 'Supports'}{' '}
                      ({payload.screener.ClusterDensityCount})
                    </span>
                    <span className="text-[10px] font-normal text-slate-400 dark:text-zinc-500">
                      By Timeframe → Closest %
                    </span>
                  </div>
                  {groupedHtfLevels.length > 0 ? (
                    <div className="space-y-1.5 font-mono">
                      {groupedHtfLevels.map((group) => (
                        <div
                          key={group.timeframe}
                          className="flex items-start gap-2"
                        >
                          <span className="mt-0.5 inline-flex w-10 shrink-0 items-center justify-center rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-black text-white dark:bg-amber-500/20 dark:border dark:border-amber-500/45 dark:text-amber-300">
                            {group.timeframe}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {group.levels.map((lvl, idx) => {
                              const pctStr = `${lvl.signedPct >= 0 ? '+' : ''}${lvl.signedPct.toFixed(1)}%`;
                              return (
                                <span
                                  key={`${lvl.label}-${idx}`}
                                  title={`${lvl.label} @ ${formatPrice(lvl.price, payload.category)} (${pctStr} from current price)`}
                                  className={cn(
                                    'rounded-md border px-2 py-0.5 text-xs font-bold',
                                    lvl.kind === 'Oggy'
                                      ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-500/50 dark:bg-blue-500/15 dark:text-blue-300'
                                      : lvl.kind === 'SAR'
                                      ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-300'
                                      : lvl.kind === 'MM7' ||
                                        lvl.kind === 'MM20'
                                      ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-cyan-500/45 dark:bg-cyan-500/15 dark:text-cyan-300'
                                      : isShortSetup
                                      ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/50 dark:bg-rose-500/15 dark:text-rose-300'
                                      : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                                  )}
                                >
                                  {lvl.shortLabel}{' '}
                                  <span className="opacity-85">
                                    {formatPrice(lvl.price, payload.category)} (
                                    {pctStr})
                                  </span>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <span className="font-mono text-xs text-slate-500 dark:text-zinc-500">
                      {payload.screener.activeWallLabel}
                    </span>
                  )}
                </div>

                {/* 2. Execution Plan (Stop-Loss & Targets — Timeframe-Aware with Multi-Setup Switcher) */}
                {(() => {
                  const primaryTriggerTf: Timeframe =
                    payload.screener.bbExitTimeframe ?? 'D';
                  const activeSetupTfs = ALL_TIMEFRAMES.filter(
                    (tf) =>
                      payload.timeframes[tf]?.setup1234?.status !== 'NONE' ||
                      tf === primaryTriggerTf
                  );
                  const execTf: Timeframe =
                    selectedExecTf && activeSetupTfs.includes(selectedExecTf)
                      ? selectedExecTf
                      : primaryTriggerTf;

                  const execTfData = payload.timeframes[execTf];
                  const execSetup = execTfData?.setup1234;
                  const isPrimary = execTf === primaryTriggerTf;

                  const execSide: 'BUY' | 'SELL' | 'NONE' = isPrimary
                    ? payload.screener.setupSide
                    : execSetup && execSetup.status !== 'NONE'
                    ? execSetup.isBull
                      ? 'BUY'
                      : 'SELL'
                    : payload.screener.setupSide;

                  const execDidiPrice = isPrimary
                    ? payload.screener.didiPrice
                    : execSetup?.signalPriceLevel ?? payload.screener.didiPrice;

                  const execRiskPct = isPrimary
                    ? payload.screener.RiskToDidi
                    : execDidiPrice > 0 && payload.livePrice > 0
                    ? execSide === 'SELL'
                      ? Math.max(
                          0,
                          ((execDidiPrice - payload.livePrice) /
                            payload.livePrice) *
                            100
                        )
                      : Math.max(
                          0,
                          ((payload.livePrice - execDidiPrice) /
                            execDidiPrice) *
                            100
                        )
                    : 0;

                  const m7Price =
                    execTfData?.latestSMA7?.value ??
                    (isPrimary
                      ? payload.screener.effectiveTargetTP1?.price ?? null
                      : null);

                  const m20Price = isPrimary
                    ? payload.screener.didiM20Price ??
                      execSetup?.didiM20Price ??
                      execTfData?.latestSMA20?.value ??
                      payload.screener.macroTargetTP2?.price ??
                      null
                    : execSetup?.didiM20Price ??
                      execTfData?.latestSMA20?.value ??
                      null;

                  const m20OverridePct = isPrimary
                    ? payload.screener.didiToM20Pct
                    : execSetup?.didiToM20Pct ?? null;

                  const targetBars = [
                    {
                      key: 'm7',
                      title: `Didi → ${execTf}-M7 (TP1)`,
                      endTag: `${execTf}-M7`,
                      price: m7Price,
                      accentText: 'text-emerald-700 dark:text-emerald-400',
                      barGradient: 'from-amber-500 to-emerald-500',
                      metrics:
                        m7Price !== null
                          ? computeDidiToM20Metrics({
                              livePrice: payload.livePrice,
                              didiPrice: execDidiPrice,
                              didiM20Price: m7Price,
                              setupSide: execSide,
                            })
                          : null,
                    },
                    {
                      key: 'm20',
                      title: `Didi → ${execTf}-M20 (TP2)`,
                      endTag: `${execTf}-M20`,
                      price: m20Price,
                      accentText: 'text-sky-700 dark:text-cyan-400',
                      barGradient: 'from-amber-500 via-emerald-500 to-sky-500',
                      metrics:
                        m20Price !== null
                          ? computeDidiToM20Metrics({
                              livePrice: payload.livePrice,
                              didiPrice: execDidiPrice,
                              didiM20Price: m20Price,
                              didiToM20Pct: m20OverridePct,
                              setupSide: execSide,
                            })
                          : null,
                    },
                  ];

                  return (
                    <div className="lg:col-span-4 rounded-lg border border-slate-200 bg-white/90 p-3 dark:border-zinc-800 dark:bg-[#10141f] font-mono">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
                          <Target className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                          <span>Execution Plan</span>
                        </div>
                        {activeSetupTfs.length > 1 ? (
                          <div className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
                            {activeSetupTfs.map((tf) => {
                              const isSelected = tf === execTf;
                              const st = payload.timeframes[tf]?.setup1234;
                              return (
                                <button
                                  key={tf}
                                  type="button"
                                  title={
                                    st && st.status !== 'NONE'
                                      ? `${tf} · Step ${st.stepNumber ?? 1} ${st.isBull ? 'BUY' : 'SELL'}`
                                      : `${tf} Execution Plan`
                                  }
                                  onClick={() => setSelectedExecTf(tf)}
                                  className={cn(
                                    'rounded px-1.5 py-0.5 text-[10px] font-bold transition-colors',
                                    isSelected
                                      ? 'bg-amber-500 text-black shadow-sm'
                                      : 'text-slate-600 hover:text-slate-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                                  )}
                                >
                                  {tf}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                            {execTf}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-zinc-400">
                            Stop-Loss ({execTf} Didi)
                          </span>
                          <span className="font-bold text-rose-700 dark:text-rose-400 text-right">
                            {formatPrice(execDidiPrice, payload.category)}{' '}
                            <span className="text-[11px] font-semibold">
                              ({execRiskPct.toFixed(2)}% risk)
                            </span>
                          </span>
                        </div>

                        <div className="space-y-1.5">
                          {targetBars.map((t) => (
                            <div
                              key={t.key}
                              className="rounded-md border border-slate-200/80 bg-slate-50/80 px-2 py-1.5 dark:border-zinc-800/80 dark:bg-zinc-900/50 space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                                  {t.title}
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span
                                    className={cn('font-bold', t.accentText)}
                                  >
                                    {formatPrice(t.price, payload.category)}
                                  </span>
                                  {t.metrics && (
                                    <span className="text-[10px] font-semibold text-slate-600 dark:text-zinc-300">
                                      ({t.metrics.didiToM20Pct.toFixed(2)}%)
                                    </span>
                                  )}
                                  {t.metrics?.rrToM20 !== null &&
                                    t.metrics?.rrToM20 !== undefined && (
                                      <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                        {t.metrics.rrToM20 >= 9.9
                                          ? '>9.9R'
                                          : `${t.metrics.rrToM20.toFixed(1)}R`}
                                      </span>
                                    )}
                                </div>
                              </div>
                              {t.metrics && (
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[9px] text-amber-600 dark:text-amber-400 font-bold">
                                    Didi
                                  </span>
                                  <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-zinc-800">
                                    <div
                                      className={cn(
                                        'h-full rounded-full bg-gradient-to-r',
                                        t.barGradient
                                      )}
                                      style={{
                                        width: `${Math.max(
                                          4,
                                          t.metrics.progressPct
                                        )}%`,
                                      }}
                                    />
                                  </div>
                                  <span
                                    className={cn(
                                      'text-[9px] font-bold',
                                      t.accentText
                                    )}
                                  >
                                    {t.endTag}
                                  </span>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* 3. Score Components Breakdown (5 Pillars incl. S/R Closeness) */}
                {payload.screener.scoreBreakdown && (
                  <div className="lg:col-span-3 rounded-lg border border-slate-200 bg-white/90 p-3 dark:border-zinc-800 dark:bg-[#10141f] font-mono">
                    <div className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
                      Score Components
                    </div>
                    <div className="space-y-1.5 text-[11px]">
                      {(
                        [
                          {
                            label: 'Timeframes',
                            val: payload.screener.scoreBreakdown.timeframePts,
                            max: 25,
                          },
                          {
                            label: 'HTF S/R Count',
                            val: payload.screener.scoreBreakdown.srCountPts,
                            max: 20,
                          },
                          {
                            label: `S/R Closeness (${(
                              payload.screener.scoreBreakdown.nearestSrDistPct ??
                              0
                            ).toFixed(1)}%)`,
                            val:
                              payload.screener.scoreBreakdown.srClosenessPts ??
                              0,
                            max: 15,
                          },
                          {
                            label: 'Didi Earliness',
                            val: payload.screener.scoreBreakdown.earlinessPts,
                            max: 15,
                          },
                          {
                            label: `BB Div (${
                              payload.screener.scoreBreakdown.bbExpansionPct >= 0
                                ? '+'
                                : ''
                            }${payload.screener.scoreBreakdown.bbExpansionPct.toFixed(
                              0
                            )}%)`,
                            val: payload.screener.scoreBreakdown.bbDivergencePts,
                            max: 10,
                          },
                          {
                            label: 'Confirmation',
                            val:
                              payload.screener.scoreBreakdown.confirmationPts ??
                              0,
                            max: 15,
                          },
                        ] as Array<{ label: string; val: number; max: number }>
                      ).map((item) => {
                        const pct = Math.min(
                          100,
                          Math.round((item.val / item.max) * 100)
                        );
                        return (
                          <div key={item.label} className="space-y-0.5">
                            <div className="flex items-center justify-between text-slate-600 dark:text-zinc-300">
                              <span>{item.label}</span>
                              <span className="font-bold text-slate-900 dark:text-white">
                                {item.val}/{item.max}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-zinc-800">
                              <div
                                className="h-full rounded-full bg-amber-500 dark:bg-amber-400"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Compact Chart Markers (Show/Hide) & Tools Controls Bar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-3 dark:border-zinc-800">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-amber-400/90 mr-0.5">
            <Eye className="h-3.5 w-3.5" />
            Show / Hide Markers:
          </span>

          <button
            type="button"
            title="Click to show or hide Jack (Green/Red) baseline markers on all 6 charts"
            onClick={() => toggleUIPreference('showJack')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.showJack
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            {uiPreferences.showJack ? (
              <Layers className="h-3 w-3" />
            ) : (
              <EyeOff className="h-3 w-3" />
            )}
            Jack (Green/Red)
          </button>

          <button
            type="button"
            title="Click to show or hide Oggy (Blue) baseline markers on all 6 charts"
            onClick={() => toggleUIPreference('showOggy')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.showOggy
                ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-500/50 dark:bg-blue-500/15 dark:text-blue-300'
                : 'border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            {uiPreferences.showOggy ? (
              <Layers className="h-3 w-3" />
            ) : (
              <EyeOff className="h-3 w-3" />
            )}
            Oggy (Blue)
          </button>

          <button
            type="button"
            title="Click to show or hide Bollinger Bands & Yellow Cloud on all 6 charts"
            onClick={() => toggleUIPreference('showBollinger')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.showBollinger
                ? 'border-amber-300 bg-yellow-100 text-amber-900 dark:border-amber-500/55 dark:bg-amber-500/15 dark:text-amber-300'
                : 'border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            {uiPreferences.showBollinger ? (
              <Eye className="h-3 w-3" />
            ) : (
              <EyeOff className="h-3 w-3" />
            )}
            BB Yellow Cloud
          </button>

          <button
            type="button"
            title="Click to show or hide Parabolic SAR Wilder dots on all 6 charts"
            onClick={() => toggleUIPreference('showSAR')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.showSAR
                ? 'border-sky-300 bg-sky-50 text-sky-800 dark:border-cyan-500/50 dark:bg-cyan-500/15 dark:text-cyan-300'
                : 'border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            {!uiPreferences.showSAR && <EyeOff className="h-3 w-3" />}
            SAR Wilder AT.S
          </button>

          <button
            type="button"
            title="Click to show or hide numbered 1-2-3-4 Setup badges & 2 Billes (M7/M20) markers"
            onClick={() => toggleUIPreference('showDidi')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.showDidi
                ? 'border-slate-800 bg-slate-900 text-white dark:border-amber-400 dark:bg-amber-500 dark:text-black dark:shadow-[0_0_12px_rgba(245,158,11,0.28)]'
                : 'border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            {!uiPreferences.showDidi && <EyeOff className="h-3 w-3" />}
            ● Setup 1234 &amp; 2 Billes
          </button>

          <span className="hidden sm:inline text-slate-300 dark:text-zinc-700 mx-0.5">
            |
          </span>

          <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-500">
            Tools:
          </span>

          <button
            type="button"
            onClick={() => toggleUIPreference('syncCrosshair')}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              uiPreferences.syncCrosshair
                ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/55 dark:bg-indigo-500/20 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-100 text-slate-400 dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-500 dark:hover:text-zinc-300'
            )}
          >
            <Crosshair className="h-3 w-3" />
            Sync Crosshair
          </button>

          <button
            type="button"
            onClick={() => setMeasureMode((prev) => !prev)}
            title="TradingView Measure tool: Click-Move-Click or Drag on any chart (or hold Shift+Click anytime · Esc to clear)"
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
              measureMode
                ? 'border-blue-600 bg-blue-600 text-white shadow-sm dark:border-blue-400 dark:shadow-[0_0_14px_rgba(37,99,235,0.45)]'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-[#10141f] dark:text-zinc-200 dark:hover:border-amber-500/60 dark:hover:text-white'
            )}
          >
            <Ruler className="h-3 w-3" />
            Measure {measureMode ? 'ON' : '(Shift)'}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-500/50 dark:bg-rose-500/10 dark:text-rose-200">
          <ShieldAlert className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
          <div>
            <p className="font-mono font-bold">Error loading MTF chart data</p>
            <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
          </div>
        </div>
      )}

      {/* Expandable Company Fundamentals & Direct Competitors Panel (Stocks Only) */}
      {selectedAsset.category === 'stocks' && (
        <CompanyOverviewSection
          symbol={payload?.symbol || selectedAsset.symbol}
          onSelectCompetitor={(peerSym) => onChangeTicker(peerSym, 'stocks')}
        />
      )}

      {/* Sticky Mobile Timeframe Jump Bar (D, W, M, 3M, 6M, 12M) */}
      {payload && (
        <div className="md:hidden sticky top-0 z-20 -mx-1 px-1 py-1.5 backdrop-blur-md bg-slate-50/90 dark:bg-[#05070b]/90 border-b border-slate-200/80 dark:border-zinc-800/80">
          <div className="grid grid-cols-6 gap-1">
            {ALL_TIMEFRAMES.map((tf) => {
              const hasWall = wallTypeByTf.has(tf);
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => {
                    const el = document.getElementById(`chart-pane-${tf}`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className={cn(
                    'rounded-md py-1.5 font-mono text-[11px] font-bold transition-colors border',
                    hasWall
                      ? 'border-amber-400/70 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-zinc-800 dark:bg-[#0b0e14] dark:text-zinc-300'
                  )}
                >
                  {tf}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 6-Pane Simultaneous Multi-Timeframe Chart Grid: Mobile (D..12M) / Desktop xl (D,W,M / 12M,6M,3M) */}
      {loading && !payload ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ALL_TIMEFRAMES.map((tf) => (
            <div
              key={tf}
              className={cn(
                'flex h-[320px] flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 animate-pulse dark:border-zinc-800 dark:bg-[#0b0e14]',
                DESKTOP_GRID_ORDER_CLASS[tf]
              )}
            >
              <div className="h-5 w-32 rounded bg-slate-100 dark:bg-zinc-800" />
              <div className="h-56 w-full rounded bg-slate-50 dark:bg-zinc-900" />
            </div>
          ))}
        </div>
      ) : (
        payload && (
          <>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {ALL_TIMEFRAMES.map((tf) => {
                const isFocused = focusedTf === tf;
                const wallHighlight = wallTypeByTf.get(tf) ?? null;
                return (
                  <div
                    key={tf}
                    id={`chart-pane-${tf}`}
                    className={cn(
                      'scroll-mt-14',
                      DESKTOP_GRID_ORDER_CLASS[tf],
                      isFocused &&
                        'md:col-span-2 xl:col-span-3 order-first xl:order-first'
                    )}
                  >
                    <ATSChart
                      data={payload.timeframes[tf]}
                      category={payload.category}
                      livePrice={payload.livePrice}
                      preferences={uiPreferences}
                      syncBus={syncBus}
                      measureMode={measureMode}
                      isHighlightedWallTimeframe={wallHighlight !== null}
                      wallHighlightType={wallHighlight}
                      matchedBaselineLabels={(
                        payload.screener.matchedHtfLevels || []
                      )
                        .filter(
                          (m) =>
                            m.timeframe === tf &&
                            (m.kind === 'Jack' || m.kind === 'Oggy')
                        )
                        .map((m) => m.label)}
                      isExpanded={isFocused}
                      onExpand={() =>
                        setFocusedTf((prev) => (prev === tf ? null : tf))
                      }
                    />
                  </div>
                );
              })}
            </div>

            {/* Unbroken MTF Jack (Green/Red) & Oggy (Blue) Matrix Table — Pierced Lines Hidden */}
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                    Unbroken Multi-Timeframe Matrix —{' '}
                    <span className="text-amber-600 dark:text-amber-400">
                      {payload.displaySymbol}
                    </span>{' '}
                    ({payload.screener.atsState})
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-bold">
                    <span className="text-emerald-700 dark:text-emerald-400">
                      ● JACK GREEN = Support
                    </span>
                    <span className="text-rose-700 dark:text-rose-400">
                      ● JACK RED = Resistance
                    </span>
                    <span className="text-blue-600 dark:text-blue-400">
                      ● OGGY BLUE = Unbroken Oggy (Pierced Hidden)
                    </span>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-2">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>TF</TableHead>
                      <TableHead>Jack -1 (t-21)</TableHead>
                      <TableHead>Jack 0 (t-20)</TableHead>
                      <TableHead>Jack +1 (t-19)</TableHead>
                      <TableHead>Oggy -1 (t-8)</TableHead>
                      <TableHead>Oggy 0 (t-7)</TableHead>
                      <TableHead>Oggy +1 (t-6)</TableHead>
                      <TableHead>BB M20 / Upper</TableHead>
                      <TableHead>SAR Polarity</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ALL_TIMEFRAMES.map((tf) => {
                      const tfData = payload.timeframes[tf];
                      return (
                        <TableRow key={tf}>
                          <TableCell className="font-mono font-black text-amber-700 dark:text-amber-400">
                            {tf}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Jack.Jack_Minus1,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Jack.Jack_0,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Jack.Jack_Plus1,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Oggy.Oggy_Minus1,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Oggy.Oggy_0,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell>
                            {renderBaselineCell(
                              tfData.Oggy.Oggy_Plus1,
                              payload.category,
                              payload.livePrice
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-sky-700 dark:text-cyan-400 font-semibold">
                            {tfData.latestBB ? (
                              <>
                                {formatPrice(
                                  tfData.latestBB.mid,
                                  payload.category
                                )}{' '}
                                <span className="text-slate-400 dark:text-zinc-600">
                                  /
                                </span>{' '}
                                {formatPrice(
                                  tfData.latestBB.upper,
                                  payload.category
                                )}
                              </>
                            ) : (
                              <span className="text-slate-400 dark:text-zinc-600">
                                N/A
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            {tfData.latestSAR ? (
                              <Badge
                                variant={
                                  tfData.latestSAR.isBullish
                                    ? 'support'
                                    : 'resistance'
                                }
                                className="font-mono text-[10px]"
                              >
                                {tfData.latestSAR.isBullish ? 'BULL' : 'BEAR'}
                                {tfData.latestSAR.isFlip ? ' (FLIP!)' : ''}
                              </Badge>
                            ) : (
                              <span className="text-slate-400 dark:text-zinc-600">
                                —
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </>
        )
      )}
    </div>
  );
};
