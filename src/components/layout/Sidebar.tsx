'use client';

import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Loader2,
  Radar,
  Zap,
} from 'lucide-react';
import { GlobalAssetLookup } from '@/components/search/GlobalAssetLookup';
import { Badge } from '@/components/ui/badge';
import { MarketToggle } from '@/components/ui/market-toggle';
import { getStockSector, type StockSector } from '@/data/stockSectors';
import {
  getCommodityDisplayLabel,
  RUSSELL_2000_FALLBACK_TICKERS,
  STOXX_600_FALLBACK_TICKERS,
  UNIQUE_SP500_TICKERS,
} from '@/lib/assetUniverses';
import {
  compareScreenerResults,
  getSetupStepNumber,
  isAnyStepState,
} from '@/lib/atsScreener';
import { cn } from '@/lib/utils';
import {
  type ActiveDashboardView,
  type DirectionFilter,
  type StepNumber,
  type StockIndexFilter,
  useATSStore,
} from '@/store/useATSStore';
import type { AssetCategory, AtsState, Timeframe } from '@/types/ats';

const SIDEBAR_TRIGGER_TFS: readonly Timeframe[] = ['D', 'W', 'M', '3M', '6M'] as const;
const SIDEBAR_HTF_TFS: readonly Timeframe[] = ['W', 'M', '3M', '6M', '12M'] as const;

interface SidebarProps {
  onNavigateView: (view: ActiveDashboardView) => void;
  onSelectAsset: (symbol: string, category: AssetCategory) => void;
  onSwitchCategory: (category: AssetCategory) => void;
  gravityFlipped: boolean;
  onToggleGravityFlip: () => void;
}

const CATEGORY_HIT_TITLES: Record<AssetCategory, string> = {
  stocks: 'Hottest Stonk Plays',
  crypto: 'Hottest Shitcoin Plays',
  forex: 'Hottest Fiat Plays',
  commodities: 'Hottest 🤘 Rocks & Barrels',
};

function shortStateTag(
  state: AtsState | null,
  density: number,
  bbExitTf?: Timeframe | null,
  highestHtf?: Timeframe | null,
  score?: number
): string {
  if (!state) return '—';
  const step = getSetupStepNumber(state);
  if (step !== null && bbExitTf && highestHtf) {
    const scorePart = typeof score === 'number' && score > 0 ? `${score} · ` : '';
    const prefix = step >= 3 ? `S${step} ` : '';
    return `${scorePart}${prefix}${density}SR ${bbExitTf}→${highestHtf}`;
  }
  if (step !== null) return `S${step} · ${density}SR`;
  if (state === 'INVALIDATED') return 'INVAL';
  return 'NONE';
}

export const Sidebar: React.FC<SidebarProps> = ({
  onNavigateView,
  onSelectAsset,
  onSwitchCategory,
  gravityFlipped,
  onToggleGravityFlip,
}) => {
  const {
    activeView,
    activeCategory,
    selectedAsset,
    watchlists,
    screenerResults,
    screenerLoading,
    snapshotCache,
    uiPreferences,
    toggleStepFilter,
    clearStepFilters,
    toggleTimeframeFilter,
    clearTimeframeFilters,
    setTimeframeFilterScope,
    setDirectionFilter,
    clearSectorFilters,
    toggleIndexFilter,
    clearIndexFilters,
  } = useATSStore();

  const directionFilter: DirectionFilter = uiPreferences.directionFilter ?? 'ALL';

  const activeStepFilters: StepNumber[] = useMemo(
    () => uiPreferences.stepFilters ?? [],
    [uiPreferences.stepFilters]
  );
  const activeTimeframeFilters: Timeframe[] = useMemo(
    () => uiPreferences.timeframeFilters ?? [],
    [uiPreferences.timeframeFilters]
  );
  const timeframeScope = uiPreferences.timeframeFilterScope ?? 'TRIGGER';
  const activeSectorFilters: StockSector[] = useMemo(
    () => uiPreferences.sectorFilters ?? [],
    [uiPreferences.sectorFilters]
  );
  const activeIndexFilters: StockIndexFilter[] = useMemo(
    () => uiPreferences.indexFilters ?? [],
    [uiPreferences.indexFilters]
  );

  const indexMembershipSets = useMemo(() => {
    const snapUniverses = snapshotCache.stocks?.universes;
    return {
      sp500: new Set(
        snapUniverses?.sp500?.length ? snapUniverses.sp500 : UNIQUE_SP500_TICKERS
      ),
      stoxx600: new Set(
        snapUniverses?.stoxx600?.length
          ? snapUniverses.stoxx600
          : STOXX_600_FALLBACK_TICKERS
      ),
      russell2000: new Set(
        snapUniverses?.russell2000?.length
          ? snapUniverses.russell2000
          : RUSSELL_2000_FALLBACK_TICKERS
      ),
    };
  }, [snapshotCache.stocks?.universes]);

  const matchesIndexAndSector = useMemo(() => {
    return (r: (typeof screenerResults.stocks)[number]) => {
      if (activeCategory !== 'stocks') return true;
      if (activeIndexFilters.length > 0) {
        const inIdx = activeIndexFilters.some((idx) => {
          const set = indexMembershipSets[idx];
          return set.has(r.symbol) || set.has(r.displaySymbol);
        });
        if (!inIdx) return false;
      }
      if (activeSectorFilters.length > 0) {
        const sec = getStockSector(r.symbol, r.sector);
        if (!sec || !activeSectorFilters.includes(sec)) return false;
      }
      return true;
    };
  }, [
    activeCategory,
    activeIndexFilters,
    activeSectorFilters,
    indexMembershipSets,
  ]);

  const matchesTimeframe = useMemo(() => {
    return (r: (typeof screenerResults.stocks)[number]) => {
      if (activeTimeframeFilters.length === 0) return true;
      if (!isAnyStepState(r.atsState)) return false;
      if (timeframeScope === 'TRIGGER') {
        return (
          r.bbExitTimeframe !== null &&
          activeTimeframeFilters.includes(r.bbExitTimeframe)
        );
      }
      if (
        r.highestHtfTimeframe &&
        activeTimeframeFilters.includes(r.highestHtfTimeframe)
      ) {
        return true;
      }
      return (r.matchedHtfLevels || []).some((m) =>
        activeTimeframeFilters.includes(m.timeframe)
      );
    };
  }, [activeTimeframeFilters, timeframeScope]);

  const matchesDirection = useMemo(() => {
    return (r: (typeof screenerResults.stocks)[number]) => {
      if (directionFilter === 'ALL') return true;
      if (directionFilter === 'LONG') {
        return r.setupSide === 'BUY' || r.direction === 'LONG';
      }
      return r.setupSide === 'SELL' || r.direction === 'SHORT';
    };
  }, [directionFilter]);

  const categoryDirectionCounts = useMemo(() => {
    let bull = 0;
    let bear = 0;
    for (const r of screenerResults[activeCategory]) {
      if (!matchesIndexAndSector(r) || !matchesTimeframe(r)) continue;
      const step = getSetupStepNumber(r.atsState);
      if (step === null) continue;
      if (activeStepFilters.length > 0 && !activeStepFilters.includes(step)) {
        continue;
      }
      if (r.setupSide === 'BUY' || r.direction === 'LONG') bull++;
      else if (r.setupSide === 'SELL' || r.direction === 'SHORT') bear++;
    }
    return { bull, bear };
  }, [
    activeCategory,
    activeStepFilters,
    matchesIndexAndSector,
    matchesTimeframe,
    screenerResults,
  ]);

  const categoryStepCounts = useMemo(() => {
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    for (const r of screenerResults[activeCategory]) {
      if (
        !matchesIndexAndSector(r) ||
        !matchesTimeframe(r) ||
        !matchesDirection(r)
      ) {
        continue;
      }
      const step = getSetupStepNumber(r.atsState);
      if (step === 1) s1++;
      else if (step === 2) s2++;
      else if (step === 3) s3++;
      else if (step === 4) s4++;
    }
    return { s1, s2, s3, s4 };
  }, [
    activeCategory,
    matchesDirection,
    matchesIndexAndSector,
    matchesTimeframe,
    screenerResults,
  ]);

  const categoryTfCounts = useMemo(() => {
    const counts: Record<Timeframe, number> = {
      D: 0,
      W: 0,
      M: 0,
      '3M': 0,
      '6M': 0,
      '12M': 0,
    };
    for (const r of screenerResults[activeCategory]) {
      if (!matchesIndexAndSector(r) || !matchesDirection(r)) continue;
      const step = getSetupStepNumber(r.atsState);
      if (step === null) continue;
      if (activeStepFilters.length > 0 && !activeStepFilters.includes(step)) {
        continue;
      }
      if (timeframeScope === 'TRIGGER') {
        if (r.bbExitTimeframe) counts[r.bbExitTimeframe]++;
      } else {
        const tfs = new Set<Timeframe>();
        if (r.highestHtfTimeframe) tfs.add(r.highestHtfTimeframe);
        for (const m of r.matchedHtfLevels || []) tfs.add(m.timeframe);
        for (const tf of tfs) counts[tf]++;
      }
    }
    return counts;
  }, [
    activeCategory,
    activeStepFilters,
    matchesDirection,
    matchesIndexAndSector,
    screenerResults,
    timeframeScope,
  ]);

  const categoryIndexCounts = useMemo(() => {
    const counts: Record<StockIndexFilter, number> = {
      sp500: 0,
      stoxx600: 0,
      russell2000: 0,
    };
    if (activeCategory !== 'stocks') return counts;
    const stockPool =
      snapshotCache.stocks &&
      snapshotCache.stocks.results.length > screenerResults.stocks.length
        ? snapshotCache.stocks.results
        : screenerResults.stocks;
    for (const r of stockPool) {
      const step = getSetupStepNumber(r.atsState);
      if (step === null) continue;
      if (activeStepFilters.length > 0 && !activeStepFilters.includes(step)) {
        continue;
      }
      if (!matchesTimeframe(r) || !matchesDirection(r)) continue;
      if (activeSectorFilters.length > 0) {
        const sec = getStockSector(r.symbol, r.sector);
        if (!sec || !activeSectorFilters.includes(sec)) continue;
      }
      if (
        indexMembershipSets.sp500.has(r.symbol) ||
        indexMembershipSets.sp500.has(r.displaySymbol)
      ) {
        counts.sp500++;
      }
      if (
        indexMembershipSets.stoxx600.has(r.symbol) ||
        indexMembershipSets.stoxx600.has(r.displaySymbol)
      ) {
        counts.stoxx600++;
      }
      if (
        indexMembershipSets.russell2000.has(r.symbol) ||
        indexMembershipSets.russell2000.has(r.displaySymbol)
      ) {
        counts.russell2000++;
      }
    }
    return counts;
  }, [
    activeCategory,
    activeSectorFilters,
    activeStepFilters,
    indexMembershipSets,
    matchesDirection,
    matchesTimeframe,
    screenerResults.stocks,
    snapshotCache.stocks,
  ]);

  const countActiveSetups = (list: typeof screenerResults.stocks) =>
    list.filter((r) => isAnyStepState(r.atsState)).length;

  const totalActiveSetups =
    countActiveSetups(screenerResults.stocks) +
    countActiveSetups(screenerResults.crypto) +
    countActiveSetups(screenerResults.forex) +
    countActiveSetups(screenerResults.commodities);

  const selectedAssetState = useMemo(() => {
    const found = screenerResults[selectedAsset.category].find(
      (r) => r.symbol === selectedAsset.symbol
    );
    return found
      ? shortStateTag(
          found.atsState,
          found.ClusterDensityCount,
          found.bbExitTimeframe,
          found.highestHtfTimeframe
        )
      : null;
  }, [screenerResults, selectedAsset.category, selectedAsset.symbol]);

  const sidebarItems = useMemo(() => {
    const scanned = [...screenerResults[activeCategory]].sort((a, b) =>
      compareScreenerResults(a, b, uiPreferences.sortBy || 'STATE')
    );
    if (scanned.length > 0) {
      const filtered = scanned.filter((r) => {
        if (!matchesIndexAndSector(r)) return false;
        if (!matchesTimeframe(r)) return false;
        if (!matchesDirection(r)) return false;
        if (activeStepFilters.length > 0) {
          const step = getSetupStepNumber(r.atsState);
          if (step === null || !activeStepFilters.includes(step)) return false;
        }
        return true;
      });
      return filtered.slice(0, 40).map((r) => ({
        symbol: r.symbol,
        displaySymbol: r.displaySymbol,
        atsState: r.atsState as AtsState | null,
        density: r.ClusterDensityCount,
        riskToDidi: r.RiskToDidi,
        direction: r.direction,
        wallLabel: r.activeWallLabel,
        bbExitTimeframe: r.bbExitTimeframe,
        highestHtfTimeframe: r.highestHtfTimeframe,
        score: r.setupConfidenceScore ?? 0,
      }));
    }
    return watchlists[activeCategory].slice(0, 20).map((sym) => ({
      symbol: sym,
      displaySymbol:
        activeCategory === 'commodities' && sym.endsWith('=F')
          ? getCommodityDisplayLabel(sym)
          : sym.replace(/=X$/, ''),
      atsState: null as AtsState | null,
      density: 0,
      riskToDidi: 0,
      direction: 'NEUTRAL' as const,
      wallLabel: '',
      bbExitTimeframe: null as Timeframe | null,
      highestHtfTimeframe: null as Timeframe | null,
      score: 0,
    }));
  }, [
    activeCategory,
    activeStepFilters,
    matchesDirection,
    matchesIndexAndSector,
    matchesTimeframe,
    screenerResults,
    uiPreferences.sortBy,
    watchlists,
  ]);

  const [mobileRankingOpen, setMobileRankingOpen] = useState(false);

  const currentRankIdx = useMemo(() => {
    if (selectedAsset.category !== activeCategory) return -1;
    return sidebarItems.findIndex(
      (item) => item.symbol === selectedAsset.symbol
    );
  }, [activeCategory, selectedAsset.category, selectedAsset.symbol, sidebarItems]);

  const handleStepRanking = (delta: -1 | 1) => {
    if (sidebarItems.length === 0) return;
    let nextIdx: number;
    if (currentRankIdx < 0) {
      nextIdx = delta > 0 ? 0 : sidebarItems.length - 1;
    } else {
      nextIdx =
        (currentRankIdx + delta + sidebarItems.length) % sidebarItems.length;
    }
    const target = sidebarItems[nextIdx];
    if (target) {
      onSelectAsset(target.symbol, activeCategory);
    }
  };

  return (
    <aside className="flex w-full flex-col border-b border-slate-200 bg-white text-slate-900 dark:border-zinc-800/90 dark:bg-[#080a10] dark:text-zinc-100 lg:sticky lg:top-0 lg:h-screen lg:w-64 xl:w-72 lg:shrink-0 lg:border-b-0 lg:border-r">
      {/* SMARTBERG Brand Header */}
      <div className="sb-scanline flex items-center justify-between border-b border-slate-200 bg-gradient-to-r from-amber-50 via-white to-slate-50 px-4 py-4 dark:border-zinc-800/90 dark:from-[#0e121b] dark:via-[#0b0e14] dark:to-[#120f08]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 border border-amber-400 text-amber-700 shadow-sm dark:bg-amber-500/15 dark:border-amber-500/60 dark:text-amber-400 dark:shadow-[0_0_16px_rgba(245,158,11,0.28)]">
            <Zap className="h-5 w-5 fill-amber-400/20" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-base font-black tracking-wide text-slate-950 dark:text-white">
                Smart<span className="text-amber-600 dark:text-amber-400">Berg</span>
              </span>
              <button
                type="button"
                onClick={onToggleGravityFlip}
                title={
                  gravityFlipped
                    ? 'Click (or press Esc) to restore SmartBerg'
                    : 'Degens Anonymous Support Group — Click for emergency portfolio recovery'
                }
                className={cn(
                  'rounded px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-tight transition-all hover:scale-105 active:scale-95 cursor-pointer whitespace-nowrap',
                  gravityFlipped
                    ? 'bg-rose-500 text-white shadow-[0_0_12px_rgba(244,63,94,0.6)] animate-pulse'
                    : 'border border-amber-400/70 bg-amber-100/80 text-amber-900 hover:bg-amber-200 dark:border-amber-500/45 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25'
                )}
              >
                {gravityFlipped ? '🙃 SOS' : 'PLZ HALP!'}
              </button>
            </div>
            <p className="font-mono text-[9px] tracking-tight text-slate-500 dark:text-zinc-400">
              Wrong non-financial advice since 2026
            </p>
          </div>
        </div>
      </div>

      {/* Always-Visible 1-Click Market Toggle (Stocks | Crypto | FX) + Lookup */}
      <div className="border-b border-slate-200 px-3 py-2.5 space-y-2 bg-slate-50/70 dark:border-zinc-800/90 dark:bg-[#0b0e16]">
        <MarketToggle
          value={activeCategory}
          onChange={onSwitchCategory}
          size="sm"
          fullWidth
        />
        <GlobalAssetLookup onSelectForCharts={onSelectAsset} />
      </div>

      {/* Primary View Navigation */}
      <nav className="p-3 space-y-1.5">
        <p className="px-2 pb-1 font-mono text-[10px] font-bold uppercase tracking-widest text-slate-400 dark:text-zinc-500">
          Terminal Decks
        </p>

        <button
          type="button"
          onClick={() => onNavigateView('screener')}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-mono transition-all border',
            activeView === 'screener'
              ? 'bg-amber-50 text-amber-900 border-amber-400 shadow-sm font-bold dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/60 dark:shadow-[0_0_14px_rgba(245,158,11,0.15)]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 border-transparent font-medium dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
          )}
        >
          <span className="flex items-center gap-2.5">
            <Radar className="h-4 w-4" />
            <span>Smartberg Screener</span>
          </span>
          {totalActiveSetups > 0 && (
            <Badge
              variant="support"
              className="px-1.5 py-0 text-[10px] font-mono font-extrabold"
            >
              {totalActiveSetups}
            </Badge>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigateView('charts')}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-mono transition-all border',
            activeView === 'charts'
              ? 'bg-amber-50 text-amber-900 border-amber-400 shadow-sm font-bold dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/60 dark:shadow-[0_0_14px_rgba(245,158,11,0.15)]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 border-transparent font-medium dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100'
          )}
        >
          <span className="flex items-center gap-2.5">
            <BarChart3 className="h-4 w-4" />
            <span>6-Pane Terminal</span>
          </span>
          <span className="flex items-center gap-1 font-mono text-[11px] text-slate-700 dark:text-zinc-200">
            <span>{selectedAsset.symbol.replace(/=X$/, '')}</span>
            {selectedAssetState && (
              <span className="rounded border border-slate-200 bg-slate-100 px-1 py-0.5 text-[9px] text-amber-700 font-bold dark:border-zinc-700 dark:bg-zinc-900 dark:text-amber-300">
                {selectedAssetState}
              </span>
            )}
          </span>
        </button>
      </nav>

      {/* Mobile Collapsible Ranking Accordion Bar + Prev/Next Stepper */}
      <div className="lg:hidden flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/90 px-3 py-2 dark:border-zinc-800/90 dark:bg-[#0b0e16]">
        <button
          type="button"
          onClick={() => setMobileRankingOpen((o) => !o)}
          aria-expanded={mobileRankingOpen}
          className="flex flex-1 min-w-0 items-center justify-between gap-2 rounded-lg border border-amber-400/60 bg-amber-50/80 px-2.5 py-1.5 text-left font-mono text-xs font-bold text-amber-900 transition-colors hover:bg-amber-100/80 dark:border-amber-500/45 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
        >
          <span className="flex items-center gap-1.5 truncate">
            <Compass className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="truncate text-[11px] uppercase tracking-wider">
              {CATEGORY_HIT_TITLES[activeCategory]}
            </span>
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-black text-amber-900 dark:text-amber-200">
              {sidebarItems.length}
            </span>
          </span>
          {mobileRankingOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0" />
          )}
        </button>

        {sidebarItems.length > 0 && (
          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 font-mono dark:border-zinc-800 dark:bg-[#080a10]">
            <button
              type="button"
              onClick={() => handleStepRanking(-1)}
              aria-label="Previous ranked play"
              title="Previous ranked play"
              className="rounded p-1.5 text-slate-700 hover:bg-slate-100 active:scale-95 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-1 text-[10px] font-bold text-slate-600 dark:text-zinc-400 tabular-nums">
              {currentRankIdx >= 0 ? `#${currentRankIdx + 1}` : '—'}/
              {sidebarItems.length}
            </span>
            <button
              type="button"
              onClick={() => handleStepRanking(1)}
              aria-label="Next ranked play"
              title="Next ranked play"
              className="rounded p-1.5 text-slate-700 hover:bg-slate-100 active:scale-95 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Always-Visible Mobile Stocks Index Filter (ALL / S&P 500 / STOXX / R2000) */}
      {activeCategory === 'stocks' && (
        <div className="lg:hidden grid grid-cols-4 gap-1 border-t border-slate-200 bg-slate-50/70 px-3 py-1.5 font-mono dark:border-zinc-800/90 dark:bg-[#080a10]">
          <button
            type="button"
            onClick={() => clearIndexFilters()}
            className={cn(
              'rounded px-1.5 py-1 text-[10px] font-bold transition-colors border',
              activeIndexFilters.length === 0
                ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-black'
                : 'border-slate-200 bg-white text-slate-600 hover:text-slate-950 dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-400'
            )}
          >
            ALL
          </button>
          {(
            [
              { id: 'sp500', label: 'S&P 500', title: 'S&P 500' },
              { id: 'stoxx600', label: 'STOXX', title: 'STOXX Europe 600' },
              { id: 'russell2000', label: 'R2000', title: 'Russell 2000' },
            ] as Array<{
              id: StockIndexFilter;
              label: string;
              title: string;
            }>
          ).map((idxOpt) => {
            const isOn = activeIndexFilters.includes(idxOpt.id);
            return (
              <button
                key={idxOpt.id}
                type="button"
                title={`${idxOpt.title} (${categoryIndexCounts[idxOpt.id]})`}
                onClick={() => toggleIndexFilter(idxOpt.id)}
                className={cn(
                  'rounded px-1 py-1 text-[10px] font-bold leading-tight transition-colors border',
                  isOn
                    ? 'border-amber-500 bg-amber-500 text-black shadow-sm dark:shadow-[0_0_10px_rgba(245,158,11,0.3)]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-300'
                )}
              >
                <span className="truncate">{idxOpt.label}</span>{' '}
                <span className="text-[9px] opacity-80">
                  {categoryIndexCounts[idxOpt.id]}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Ranked Active Setups List (always visible on lg+, collapsible accordion on mobile) */}
      <div
        className={cn(
          'flex-col border-t border-slate-200 dark:border-zinc-800/90 p-3 overflow-y-auto lg:flex lg:flex-1',
          mobileRankingOpen ? 'flex max-h-[62vh] lg:max-h-none' : 'hidden'
        )}
      >
        <div className="flex items-center justify-between px-2 pb-1.5">
          <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-amber-700 dark:text-amber-400/90">
            <Compass className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            {CATEGORY_HIT_TITLES[activeCategory]}
          </span>
          <span className="text-[10px] font-mono uppercase text-slate-400 dark:text-zinc-500">
            Signal
          </span>
        </div>

        {/* Compact Direction Filter Bar (ALL / BULL / BEAR) */}
        <div className="mb-2 grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#0d111a]">
          <button
            type="button"
            onClick={() => setDirectionFilter('ALL')}
            className={cn(
              'rounded px-1 py-1 text-[10px] font-mono font-bold transition-colors',
              directionFilter === 'ALL'
                ? 'bg-slate-900 text-white shadow-sm dark:bg-zinc-100 dark:text-black'
                : 'text-slate-600 hover:text-slate-950 dark:text-zinc-400 dark:hover:text-zinc-100'
            )}
          >
            ALL
          </button>
          <button
            type="button"
            title={`Bullish / Buy setups (${categoryDirectionCounts.bull})`}
            onClick={() =>
              setDirectionFilter(directionFilter === 'LONG' ? 'ALL' : 'LONG')
            }
            className={cn(
              'rounded px-1 py-1 text-[10px] font-mono font-bold transition-colors',
              directionFilter === 'LONG'
                ? 'bg-emerald-600 text-white shadow-sm dark:bg-emerald-400 dark:text-black dark:shadow-[0_0_10px_rgba(52,211,153,0.3)]'
                : 'bg-white/80 text-emerald-700 hover:bg-emerald-50 dark:bg-zinc-900/90 dark:text-emerald-400 dark:hover:bg-zinc-800'
            )}
          >
            🐂 BULL{' '}
            <span className="text-[9px] opacity-80">
              {categoryDirectionCounts.bull}
            </span>
          </button>
          <button
            type="button"
            title={`Bearish / Sell setups (${categoryDirectionCounts.bear})`}
            onClick={() =>
              setDirectionFilter(directionFilter === 'SHORT' ? 'ALL' : 'SHORT')
            }
            className={cn(
              'rounded px-1 py-1 text-[10px] font-mono font-bold transition-colors',
              directionFilter === 'SHORT'
                ? 'bg-rose-600 text-white shadow-sm dark:bg-rose-400 dark:text-black dark:shadow-[0_0_10px_rgba(251,113,133,0.3)]'
                : 'bg-white/80 text-rose-700 hover:bg-rose-50 dark:bg-zinc-900/90 dark:text-rose-400 dark:hover:bg-zinc-800'
            )}
          >
            🐻 BEAR{' '}
            <span className="text-[9px] opacity-80">
              {categoryDirectionCounts.bear}
            </span>
          </button>
        </div>

        {/* Compact Step 1 / 2 / 3 / 4 Multi-Select Filter Bar */}
        <div className="mb-2 grid grid-cols-5 gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#0d111a]">
          <button
            type="button"
            onClick={() => clearStepFilters()}
            className={cn(
              'rounded px-1 py-1 text-[10px] font-mono font-bold transition-colors',
              activeStepFilters.length === 0
                ? 'bg-slate-900 text-white shadow-sm dark:bg-zinc-100 dark:text-black'
                : 'text-slate-600 hover:text-slate-950 dark:text-zinc-400 dark:hover:text-zinc-100'
            )}
          >
            ALL
          </button>
          {(
            [
              {
                step: 1 as StepNumber,
                label: 'S1',
                count: categoryStepCounts.s1,
                title: `Step 1: The Wall (${categoryStepCounts.s1})`,
                onClass:
                  'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_10px_rgba(245,158,11,0.3)]',
              },
              {
                step: 2 as StepNumber,
                label: 'S2',
                count: categoryStepCounts.s2,
                title: `Step 2: Reversal Confirmed (${categoryStepCounts.s2})`,
                onClass:
                  'bg-emerald-600 text-white shadow-sm dark:bg-emerald-400 dark:text-black dark:shadow-[0_0_10px_rgba(52,211,153,0.3)]',
              },
              {
                step: 3 as StepNumber,
                label: 'S3',
                count: categoryStepCounts.s3,
                title: `Step 3: TP1 M7 Hit (${categoryStepCounts.s3})`,
                onClass:
                  'bg-sky-600 text-white shadow-sm dark:bg-cyan-400 dark:text-black dark:shadow-[0_0_10px_rgba(34,211,238,0.3)]',
              },
              {
                step: 4 as StepNumber,
                label: 'S4',
                count: categoryStepCounts.s4,
                title: `Step 4: TP2 M20 Hit (${categoryStepCounts.s4})`,
                onClass:
                  'bg-violet-600 text-white shadow-sm dark:bg-violet-400 dark:text-black dark:shadow-[0_0_10px_rgba(167,139,250,0.3)]',
              },
            ]
          ).map((opt) => {
            const isOn = activeStepFilters.includes(opt.step);
            return (
              <button
                key={opt.step}
                type="button"
                title={opt.title}
                onClick={() => toggleStepFilter(opt.step)}
                className={cn(
                  'rounded px-1 py-1 text-[9px] font-bold transition-colors font-mono leading-tight',
                  isOn
                    ? opt.onClass
                    : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800'
                )}
              >
                <div>{opt.label}</div>
                <div className="text-[8px] opacity-80">{opt.count}</div>
              </button>
            );
          })}
        </div>

        {/* Compact Timeframe Multi-Select Filter Bar (BB Exit <-> HTF Wall) */}
        <div className="mb-2 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-zinc-800 dark:bg-[#0d111a]">
          <div className="mb-1 flex items-center justify-between px-1">
            <button
              type="button"
              title="Click to switch between BB-Exit trigger timeframe and Higher-Timeframe (HTF) S/R wall"
              onClick={() =>
                setTimeframeFilterScope(
                  timeframeScope === 'TRIGGER' ? 'HTF' : 'TRIGGER'
                )
              }
              className="rounded px-1 py-0.5 font-mono text-[9px] font-extrabold uppercase tracking-wider text-amber-700 hover:bg-amber-200/70 dark:text-amber-400 dark:hover:bg-amber-500/15 transition-colors"
            >
              {timeframeScope === 'TRIGGER' ? 'TF · BB Exit ⇄' : 'TF · HTF Wall ⇄'}
            </button>
            <button
              type="button"
              onClick={() => clearTimeframeFilters()}
              className={cn(
                'rounded px-1.5 py-0.5 font-mono text-[9px] font-bold transition-colors',
                activeTimeframeFilters.length === 0
                  ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-black'
                  : 'text-slate-600 hover:text-slate-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              )}
            >
              ALL
            </button>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {(timeframeScope === 'TRIGGER'
              ? SIDEBAR_TRIGGER_TFS
              : SIDEBAR_HTF_TFS
            ).map((tf) => {
              const isOn = activeTimeframeFilters.includes(tf);
              return (
                <button
                  key={tf}
                  type="button"
                  title={`${
                    timeframeScope === 'TRIGGER' ? 'BB Exit' : 'HTF Wall'
                  } ${tf} (${categoryTfCounts[tf]})`}
                  onClick={() => toggleTimeframeFilter(tf)}
                  className={cn(
                    'rounded px-1 py-1 font-mono text-[9px] font-bold leading-tight transition-colors',
                    isOn
                      ? 'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_10px_rgba(245,158,11,0.3)]'
                      : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  )}
                >
                  <div>{tf}</div>
                  <div className="text-[8px] opacity-80">
                    {categoryTfCounts[tf]}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Stocks Index Multi-Select Filter (SP500 / STOXX600 / Russell 2000) — desktop sidebar (mobile shows always-visible bar above) */}
        {activeCategory === 'stocks' && (
          <div className="hidden lg:block mb-2 rounded-lg border border-slate-200 bg-slate-100/90 p-1.5 dark:border-zinc-800 dark:bg-[#0b0e14]">
            <div className="mb-1 flex items-center justify-between gap-1">
              <span className="px-1 font-mono text-[9px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
                Index
              </span>
              <button
                type="button"
                onClick={() => clearIndexFilters()}
                className={cn(
                  'rounded px-1.5 py-0.5 font-mono text-[9px] font-bold transition-colors',
                  activeIndexFilters.length === 0
                    ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-black'
                    : 'text-slate-600 hover:text-slate-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                )}
              >
                ALL
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'sp500', label: 'S&P 500', title: 'S&P 500' },
                  { id: 'stoxx600', label: 'STOXX', title: 'STOXX Europe 600' },
                  { id: 'russell2000', label: 'R2000', title: 'Russell 2000' },
                ] as Array<{
                  id: StockIndexFilter;
                  label: string;
                  title: string;
                }>
              ).map((idxOpt) => {
                const isOn = activeIndexFilters.includes(idxOpt.id);
                return (
                  <button
                    key={idxOpt.id}
                    type="button"
                    title={`${idxOpt.title} (${categoryIndexCounts[idxOpt.id]})`}
                    onClick={() => toggleIndexFilter(idxOpt.id)}
                    className={cn(
                      'rounded px-1 py-1 font-mono text-[9px] font-bold leading-tight transition-colors',
                      isOn
                        ? 'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_10px_rgba(245,158,11,0.3)]'
                        : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    )}
                  >
                    <div>{idxOpt.label}</div>
                    <div className="text-[8px] opacity-80">
                      {categoryIndexCounts[idxOpt.id]}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Active Sector filter notice in sidebar (when Stocks filtered by sector) */}
        {activeCategory === 'stocks' && activeSectorFilters.length > 0 && (
          <div className="mb-2">
            <div className="flex items-center justify-between gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-1 font-mono text-[9px] text-sky-900 dark:border-cyan-500/40 dark:bg-cyan-500/10 dark:text-cyan-300">
              <span className="truncate">
                Sector: <strong>{activeSectorFilters.join(', ')}</strong>
              </span>
              <button
                type="button"
                onClick={() => clearSectorFilters()}
                className="shrink-0 underline hover:text-sky-600 dark:hover:text-white"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        <div className="space-y-1">
          {sidebarItems.length === 0 && screenerResults[activeCategory].length > 0 && (
            <div className="px-2 py-4 text-center font-mono text-[11px] text-slate-400 dark:text-zinc-500">
              No plays match these filters.
            </div>
          )}
          {sidebarItems.map((item, idx) => {
            const isCurrent =
              activeView === 'charts' &&
              selectedAsset.symbol === item.symbol &&
              selectedAsset.category === activeCategory;

            const badgeClass =
              item.atsState === 'STEP 2: REVERSAL CONFIRMED'
                ? item.direction === 'SHORT'
                  ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/50 dark:bg-rose-500/15 dark:text-rose-300'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                : item.atsState === 'STEP 1: THE WALL'
                ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/50 dark:bg-amber-500/15 dark:text-amber-300'
                : item.atsState === 'STEP 3: TP1 (M7) HIT'
                ? 'border-sky-300 bg-sky-50 text-sky-800 dark:border-cyan-500/50 dark:bg-cyan-500/15 dark:text-cyan-300'
                : item.atsState === 'STEP 4: TP2 (M20) HIT'
                ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/50 dark:bg-violet-500/15 dark:text-violet-300'
                : item.atsState === 'INVALIDATED'
                ? 'border-rose-200 bg-rose-50/50 text-rose-600 line-through dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-400'
                : 'border-slate-200 bg-slate-100 text-slate-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500';

            return (
              <button
                key={item.symbol}
                type="button"
                title={
                  item.atsState
                    ? `${item.displaySymbol} — ${item.atsState} • ${item.density} line(s) • Risk to Didi: ${item.riskToDidi.toFixed(2)}%`
                    : `${item.displaySymbol} — Awaiting scan...`
                }
                onClick={() => {
                  onSelectAsset(item.symbol, activeCategory);
                  setMobileRankingOpen(false);
                }}
                className={cn(
                  'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs font-mono transition-colors border',
                  isCurrent
                    ? 'border-amber-500 bg-amber-50 text-slate-950 font-bold shadow-sm dark:border-amber-400/80 dark:bg-amber-500/20 dark:text-amber-100 dark:shadow-[0_0_12px_rgba(245,158,11,0.18)]'
                    : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-950 dark:text-zinc-300 dark:hover:bg-zinc-800/70 dark:hover:text-white'
                )}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <span className="w-4 text-[10px] text-slate-400 dark:text-zinc-500 text-right">
                    {idx + 1}.
                  </span>
                  {item.direction === 'LONG' && isAnyStepState(item.atsState) && (
                    <span className="rounded bg-emerald-100 border border-emerald-300 px-1 text-[9px] font-black text-emerald-800 dark:bg-emerald-500/20 dark:border-emerald-500/40 dark:text-emerald-300">
                      B
                    </span>
                  )}
                  {item.direction === 'SHORT' && isAnyStepState(item.atsState) && (
                    <span className="rounded bg-rose-100 border border-rose-300 px-1 text-[9px] font-black text-rose-800 dark:bg-rose-500/20 dark:border-rose-500/40 dark:text-rose-300">
                      S
                    </span>
                  )}
                  <span className="truncate">{item.displaySymbol}</span>
                </span>

                {item.atsState !== null ? (
                  <span
                    className={cn(
                      'rounded border px-1.5 py-0.5 text-[9px] font-bold shrink-0',
                      badgeClass
                    )}
                  >
                    {shortStateTag(
                      item.atsState,
                      item.density,
                      item.bbExitTimeframe,
                      item.highestHtfTimeframe,
                      item.score
                    )}
                  </span>
                ) : screenerLoading[activeCategory] ? (
                  <Loader2 className="h-3 w-3 animate-spin text-amber-500 dark:text-amber-400 shrink-0" />
                ) : (
                  <span className="text-[10px] text-slate-400 dark:text-zinc-600">
                    —
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Footer Info */}
      <div className="hidden lg:block border-t border-slate-200 bg-slate-50 px-4 py-3 font-mono text-[10px] text-slate-500 dark:border-zinc-800/90 dark:bg-[#06080d] dark:text-zinc-500">
        <div className="flex items-center justify-between">
          <span className="uppercase">Horizons</span>
          <span className="text-slate-700 dark:text-zinc-300 font-semibold">
            D · W · M / 12M · 6M · 3M
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="uppercase">Matrix</span>
          <span className="text-amber-600 dark:text-amber-400 font-semibold">
            Jack G/R · Oggy Blue
          </span>
        </div>
        <div className="mt-1.5 border-t border-slate-200 pt-1.5 text-[9px] text-slate-400 dark:border-zinc-800/80 dark:text-zinc-500">
          SmartBerg · 0% Alpha Guaranteed
        </div>
      </div>
    </aside>
  );
};
