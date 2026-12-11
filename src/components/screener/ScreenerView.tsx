'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownUp,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Target,
  Trash2,
  Zap,
} from 'lucide-react';
import { triggerGlobalAssetLookup } from '@/components/search/GlobalAssetLookup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { MarketToggle } from '@/components/ui/market-toggle';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  ALL_STOCK_SECTORS,
  getStockSector,
  type StockSector,
} from '@/data/stockSectors';
import {
  RUSSELL_2000_FALLBACK_TICKERS,
  STOXX_600_FALLBACK_TICKERS,
  UNIQUE_SP500_TICKERS,
  UNIVERSE_PRESETS,
} from '@/lib/assetUniverses';
import {
  compareScreenerResults,
  getSetupStepNumber,
  isAnyStepState,
  type ScreenerSortKey,
} from '@/lib/atsScreener';
import { decodeCompactSnapshot } from '@/lib/snapshotCodec';
import { refreshLiveQuotesForCategory } from '@/lib/liveQuoteRescore';
import { cn, formatPrice } from '@/lib/utils';
import {
  type DirectionFilter,
  monitoredKey,
  type StepNumber,
  type StockIndexFilter,
  useATSStore,
} from '@/store/useATSStore';
import {
  ALL_TIMEFRAMES,
  type AssetCategory,
  type AtsState,
  type ScreenerResult,
  type Timeframe,
} from '@/types/ats';

interface ScreenerViewProps {
  onSelectCandidate: (symbol: string, category: AssetCategory) => void;
  onSwitchCategory: (category: AssetCategory) => void;
}

const CATEGORY_PLACEHOLDERS: Record<AssetCategory, string> = {
  stocks: 'Add custom Stonk/ETF (e.g., SNOW, ARM, SU.PA)...',
  crypto: 'Add custom Shitcoin (e.g., HYPE, TAO, PEPE)...',
  forex: 'Add custom Fiat pair (e.g., DXY, EURPLN, USDNOK)...',
};

const BATCH_SIZE = 25;
const PARALLEL_BATCHES = 3;

function getStateBadgeStyle(
  state: AtsState,
  setupSide: 'BUY' | 'SELL' | 'NONE'
): {
  variant: 'support' | 'resistance' | 'amber' | 'sky' | 'outline' | 'default';
  subLabel: string;
} {
  if (state === 'STEP 2: REVERSAL CONFIRMED') {
    return {
      variant: setupSide === 'SELL' ? 'resistance' : 'support',
      subLabel: 'CONSERVATIVE • STEP 2',
    };
  }
  if (state === 'STEP 1: THE WALL') {
    return {
      variant: 'amber',
      subLabel: 'AGGRESSIVE • STEP 1',
    };
  }
  if (state === 'STEP 3: TP1 (M7) HIT') {
    return {
      variant: 'sky',
      subLabel: 'TP1 M7 HIT • STEP 3',
    };
  }
  if (state === 'STEP 4: TP2 (M20) HIT') {
    return {
      variant: 'default',
      subLabel: 'TP2 M20 HIT • STEP 4',
    };
  }
  if (state === 'INVALIDATED') {
    return {
      variant: 'resistance',
      subLabel: 'DIDI BREACHED >1%',
    };
  }
  return {
    variant: 'outline',
    subLabel: 'GATEKEEPER FILTERED',
  };
}

const TRIGGER_TF_OPTIONS: readonly Timeframe[] = ['D', 'W', 'M', '3M', '6M'] as const;
const HTF_WALL_TF_OPTIONS: readonly Timeframe[] = ['W', 'M', '3M', '6M', '12M'] as const;

const SECTOR_SHORT_LABELS: Record<StockSector, string> = {
  Technology: 'Tech',
  Financials: 'Financials',
  'Health Care': 'Health Care',
  Industrials: 'Industrials',
  'Consumer Discretionary': 'Cons. Disc.',
  'Consumer Staples': 'Cons. Staples',
  Energy: 'Energy',
  'Communication Services': 'Comm. Svcs',
  Materials: 'Materials',
  Utilities: 'Utilities',
  'Real Estate': 'Real Estate',
};

export const ScreenerView: React.FC<ScreenerViewProps> = ({
  onSelectCandidate,
  onSwitchCategory,
}) => {
  const {
    activeCategory,
    universePreset,
    setUniversePreset,
    getActiveSymbolsForCategory,
    getPresetCount,
    addTicker,
    removeTicker,
    screenerResults,
    screenerLoading,
    liveQuotesLoading,
    lastLiveQuotedAt,
    scanProgress,
    screenerErrors,
    lastScannedAt,
    snapshotCache,
    dataSource,
    snapshotChecked,
    loadSnapshot,
    markSnapshotChecked,
    startCategoryScan,
    appendScreenerBatch,
    finishCategoryScan,
    uiPreferences,
    setDirectionFilter,
    toggleStepFilter,
    clearStepFilters,
    toggleTimeframeFilter,
    clearTimeframeFilters,
    setTimeframeFilterScope,
    setSortBy,
    toggleIndexFilter,
    clearIndexFilters,
    toggleSectorFilter,
    clearSectorFilters,
    monitoredSetups,
    toggleMonitoredSetup,
  } = useATSStore();

  const [tickerInput, setTickerInput] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [onlyMonitored, setOnlyMonitored] = useState(false);
  const [transitionFilter, setTransitionFilter] = useState<
    'ALL' | 'TODAY' | 'UP_S2'
  >('ALL');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState<number>(60);
  const [snapshotLoading, setSnapshotLoading] = useState<boolean>(false);
  const [snapshotReason, setSnapshotReason] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  const stopActiveScan = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    finishCategoryScan(activeCategory, null);
  }, [activeCategory, finishCategoryScan]);

  const runProgressiveUniverseScan = useCallback(
    async (
      category: AssetCategory,
      symbolsList: string[],
      clearExisting = true
    ) => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      if (symbolsList.length === 0) {
        startCategoryScan(category, 0, clearExisting);
        finishCategoryScan(category, null);
        return;
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      startCategoryScan(category, symbolsList.length, clearExisting);

      let completed = 0;
      const failedSymbols: string[] = [];

      const chunks: string[][] = [];
      for (let i = 0; i < symbolsList.length; i += BATCH_SIZE) {
        chunks.push(symbolsList.slice(i, i + BATCH_SIZE));
      }

      try {
        let cursor = 0;
        const worker = async () => {
          while (cursor < chunks.length) {
            if (controller.signal.aborted) return;
            const chunk = chunks[cursor++];
            const qs = new URLSearchParams({
              category,
              symbols: chunk.join(','),
            });

            const res = await fetch(`/api/screener?${qs.toString()}`, {
              signal: controller.signal,
            });

            if (!res.ok) {
              const errJson = await res.json().catch(() => ({}));
              throw new Error(errJson?.error || `Batch HTTP ${res.status}`);
            }

            const json = await res.json();
            completed += chunk.length;

            if (Array.isArray(json.errors)) {
              for (const e of json.errors) {
                if (e?.symbol) failedSymbols.push(e.symbol);
              }
            }

            appendScreenerBatch(
              category,
              (json.results || []) as ScreenerResult[],
              Math.min(completed, symbolsList.length),
              symbolsList.length
            );
          }
        };

        await Promise.all(
          Array.from(
            { length: Math.min(PARALLEL_BATCHES, chunks.length) },
            () => worker()
          )
        );

        if (!controller.signal.aborted) {
          const warnMsg =
            failedSymbols.length > 0
              ? `Completed with ${failedSymbols.length} unavailable symbol(s): ${failedSymbols
                  .slice(0, 5)
                  .join(', ')}${failedSymbols.length > 5 ? '…' : ''}`
              : null;
          finishCategoryScan(category, warnMsg);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        finishCategoryScan(
          category,
          err instanceof Error ? err.message : 'Screener batch scan failed'
        );
      }
    },
    [appendScreenerBatch, finishCategoryScan, startCategoryScan]
  );

  const tryFetchSnapshot = useCallback(
    async (category: AssetCategory, fresh = false): Promise<boolean> => {
      setSnapshotLoading(true);
      try {
        const qs = new URLSearchParams({ category });
        if (fresh) qs.set('fresh', '1');
        const res = await fetch(`/api/snapshot?${qs.toString()}`);
        if (!res.ok) {
          setSnapshotReason(`HTTP ${res.status}`);
          markSnapshotChecked(category);
          return false;
        }
        const json = await res.json();
        if (json?.available) {
          const decoded = decodeCompactSnapshot(json);
          if (decoded.results.length > 0) {
            setSnapshotReason(null);
            loadSnapshot(category, {
              scannedAt: decoded.scannedAt || new Date().toISOString(),
              universes: decoded.universes || {},
              results: decoded.results,
            });
            void refreshLiveQuotesForCategory(category);
            return true;
          }
        }
        setSnapshotReason(json?.reason || 'snapshot_unavailable');
        markSnapshotChecked(category);
        return false;
      } catch (err) {
        setSnapshotReason(
          err instanceof Error ? err.message : 'snapshot_fetch_error'
        );
        markSnapshotChecked(category);
        return false;
      } finally {
        setSnapshotLoading(false);
      }
    },
    [loadSnapshot, markSnapshotChecked]
  );

  const currentPresetId = universePreset[activeCategory];

  useEffect(() => {
    const existing = screenerResults[activeCategory];
    const isBusy = screenerLoading[activeCategory] || snapshotLoading;
    if (existing.length > 0 || isBusy) return;

    let cancelled = false;
    (async () => {
      if (!snapshotChecked[activeCategory] && currentPresetId !== 'custom') {
        const loaded = await tryFetchSnapshot(activeCategory, false);
        if (loaded || cancelled) return;
      }
      if (!cancelled) {
        const syms = getActiveSymbolsForCategory(activeCategory);
        // Never browser-scan 3,000+ stocks sequentially if snapshot isn't loaded yet; cap live fallback at 200
        const cappedSyms = syms.length > 200 ? syms.slice(0, 200) : syms;
        void runProgressiveUniverseScan(activeCategory, cappedSyms, true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeCategory,
    currentPresetId,
    getActiveSymbolsForCategory,
    runProgressiveUniverseScan,
    screenerLoading,
    screenerResults,
    snapshotChecked,
    snapshotLoading,
    tryFetchSnapshot,
  ]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleAddSingleTicker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tickerInput.trim()) return;

    const added = addTicker(tickerInput, activeCategory);
    setTickerInput('');
    if (!added) return;

    try {
      const qs = new URLSearchParams({
        category: activeCategory,
        symbols: added,
      });
      const res = await fetch(`/api/screener?${qs.toString()}`);
      if (res.ok) {
        const json = await res.json();
        const curProgress =
          useATSStore.getState().scanProgress[activeCategory];
        appendScreenerBatch(
          activeCategory,
          (json.results || []) as ScreenerResult[],
          curProgress.completed + 1,
          curProgress.total + 1
        );
      }
    } catch {
      // Non-fatal
    }
  };

  const rows = screenerResults[activeCategory];
  const isScanning = screenerLoading[activeCategory];
  const progress = scanProgress[activeCategory];
  const scanError = screenerErrors[activeCategory];
  const scannedTimestamp = lastScannedAt[activeCategory];

  const activeSort: ScreenerSortKey = uiPreferences.sortBy || 'STATE';
  const activeStepFilters: StepNumber[] = useMemo(
    () => uiPreferences.stepFilters ?? [],
    [uiPreferences.stepFilters]
  );
  const activeTimeframeFilters: Timeframe[] = useMemo(
    () => uiPreferences.timeframeFilters ?? [],
    [uiPreferences.timeframeFilters]
  );
  const timeframeScope = uiPreferences.timeframeFilterScope ?? 'TRIGGER';
  const activeIndexFilters: StockIndexFilter[] = useMemo(
    () => uiPreferences.indexFilters ?? [],
    [uiPreferences.indexFilters]
  );
  const activeSectorFilters: StockSector[] = useMemo(
    () => uiPreferences.sectorFilters ?? [],
    [uiPreferences.sectorFilters]
  );

  // Membership sets for instant client-side Index filtering (S&P 500 / STOXX 600 / Russell 2000)
  const indexMembershipSets = useMemo(() => {
    const snapUniverses = snapshotCache.stocks?.universes;
    return {
      sp500: new Set(
        snapUniverses?.sp500?.length
          ? snapUniverses.sp500
          : UNIQUE_SP500_TICKERS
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

  const matchesIndexFilter = useCallback(
    (r: ScreenerResult): boolean => {
      if (activeCategory !== 'stocks' || activeIndexFilters.length === 0) {
        return true;
      }
      return activeIndexFilters.some((idx) => {
        const set = indexMembershipSets[idx];
        return set.has(r.symbol) || set.has(r.displaySymbol);
      });
    },
    [activeCategory, activeIndexFilters, indexMembershipSets]
  );

  const matchesSectorFilter = useCallback(
    (r: ScreenerResult): boolean => {
      if (activeCategory !== 'stocks' || activeSectorFilters.length === 0) {
        return true;
      }
      const sec = getStockSector(r.symbol, r.sector);
      return sec !== null && activeSectorFilters.includes(sec);
    },
    [activeCategory, activeSectorFilters]
  );

  // Live active-setup counts per index (respecting Sector filter)
  const indexActiveCounts = useMemo(() => {
    const counts = { sp500: 0, stoxx600: 0, russell2000: 0 };
    if (activeCategory !== 'stocks') return counts;
    for (const r of rows) {
      if (!isAnyStepState(r.atsState) || !matchesSectorFilter(r)) continue;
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
  }, [activeCategory, indexMembershipSets, matchesSectorFilter, rows]);

  const matchesTimeframeFilter = useCallback(
    (r: ScreenerResult): boolean => {
      if (activeTimeframeFilters.length === 0) return true;
      if (!isAnyStepState(r.atsState)) return false;
      if (timeframeScope === 'TRIGGER') {
        return (
          r.bbExitTimeframe !== null &&
          activeTimeframeFilters.includes(r.bbExitTimeframe)
        );
      }
      // HTF Wall scope: matches if highestHtfTimeframe or any matched HTF level is on one of the selected timeframes
      if (
        r.highestHtfTimeframe &&
        activeTimeframeFilters.includes(r.highestHtfTimeframe)
      ) {
        return true;
      }
      return (r.matchedHtfLevels || []).some((m) =>
        activeTimeframeFilters.includes(m.timeframe)
      );
    },
    [activeTimeframeFilters, timeframeScope]
  );

  // Live active-setup counts per GICS Sector across ALL loaded stocks (respecting Index, Step & Timeframe filters)
  const sectorActiveCounts = useMemo(() => {
    const counts = {} as Record<StockSector, number>;
    for (const s of ALL_STOCK_SECTORS) counts[s] = 0;
    if (activeCategory !== 'stocks') return counts;
    for (const r of rows) {
      if (!matchesIndexFilter(r) || !matchesTimeframeFilter(r)) continue;
      const step = getSetupStepNumber(r.atsState);
      if (step === null) continue;
      if (activeStepFilters.length > 0 && !activeStepFilters.includes(step)) {
        continue;
      }
      const sec = getStockSector(r.symbol, r.sector);
      if (sec) counts[sec]++;
    }
    return counts;
  }, [
    activeCategory,
    activeStepFilters,
    matchesIndexFilter,
    matchesTimeframeFilter,
    rows,
  ]);

  // Step 1 / 2 / 3 / 4 counts respecting Index + Sector + Timeframe filters
  const stepCounts = useMemo(() => {
    const counts = { s1: 0, s2: 0, s3: 0, s4: 0 };
    for (const r of rows) {
      if (
        !matchesIndexFilter(r) ||
        !matchesSectorFilter(r) ||
        !matchesTimeframeFilter(r)
      ) {
        continue;
      }
      const step = getSetupStepNumber(r.atsState);
      if (step === 1) counts.s1++;
      else if (step === 2) counts.s2++;
      else if (step === 3) counts.s3++;
      else if (step === 4) counts.s4++;
    }
    return counts;
  }, [matchesIndexFilter, matchesSectorFilter, matchesTimeframeFilter, rows]);

  const step1Count = stepCounts.s1;
  const step2Count = stepCounts.s2;
  const step3Count = stepCounts.s3;
  const step4Count = stepCounts.s4;

  // Timeframe active counts respecting Index + Sector + Step filters
  const timeframeCounts = useMemo(() => {
    const counts: Record<Timeframe, number> = {
      D: 0,
      W: 0,
      M: 0,
      '3M': 0,
      '6M': 0,
      '12M': 0,
    };
    for (const r of rows) {
      if (!matchesIndexFilter(r) || !matchesSectorFilter(r)) continue;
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
    activeStepFilters,
    matchesIndexFilter,
    matchesSectorFilter,
    rows,
    timeframeScope,
  ]);

  const activeBuySellCounts = useMemo(() => {
    let buy = 0;
    let sell = 0;
    for (const r of rows) {
      if (
        !matchesIndexFilter(r) ||
        !matchesSectorFilter(r) ||
        !matchesTimeframeFilter(r)
      ) {
        continue;
      }
      const step = getSetupStepNumber(r.atsState);
      if (step === null) continue;
      if (activeStepFilters.length > 0 && !activeStepFilters.includes(step)) {
        continue;
      }
      if (r.setupSide === 'BUY') buy++;
      else if (r.setupSide === 'SELL') sell++;
    }
    return { buy, sell };
  }, [
    activeStepFilters,
    matchesIndexFilter,
    matchesSectorFilter,
    matchesTimeframeFilter,
    rows,
  ]);

  const sortedRows = useMemo(
    () => [...rows].sort((a, b) => compareScreenerResults(a, b, activeSort)),
    [activeSort, rows]
  );

  const monitoredCountForCategory = useMemo(() => {
    const prefix = `${activeCategory}:`;
    return Object.keys(monitoredSetups).filter((k) => k.startsWith(prefix))
      .length;
  }, [activeCategory, monitoredSetups]);

  const todayTransitionCounts = useMemo(() => {
    let today = 0;
    let upS2 = 0;
    for (const r of rows) {
      if (
        r.setupTransition === 'NEW_S1' ||
        r.setupTransition === 'UP_S2' ||
        r.setupTransition === 'UP_S3' ||
        r.setupTransition === 'UP_S4'
      ) {
        today++;
        if (r.setupTransition === 'UP_S2') upS2++;
      }
    }
    return { today, upS2 };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const query = tableSearch.trim().toUpperCase();
    return sortedRows.filter((r) => {
      if (onlyMonitored && !monitoredSetups[monitoredKey(r.category, r.symbol)]) {
        return false;
      }
      if (transitionFilter === 'TODAY') {
        if (
          r.setupTransition !== 'NEW_S1' &&
          r.setupTransition !== 'UP_S2' &&
          r.setupTransition !== 'UP_S3' &&
          r.setupTransition !== 'UP_S4'
        ) {
          return false;
        }
      } else if (transitionFilter === 'UP_S2') {
        if (r.setupTransition !== 'UP_S2') return false;
      }

      if (!matchesIndexFilter(r)) return false;
      if (!matchesSectorFilter(r)) return false;
      if (!matchesTimeframeFilter(r)) return false;

      if (activeStepFilters.length > 0) {
        const step = getSetupStepNumber(r.atsState);
        if (step === null || !activeStepFilters.includes(step)) {
          return false;
        }
      }

      if (
        uiPreferences.directionFilter === 'LONG' &&
        r.setupSide !== 'BUY'
      ) {
        return false;
      }
      if (
        uiPreferences.directionFilter === 'SHORT' &&
        r.setupSide !== 'SELL'
      ) {
        return false;
      }

      if (query) {
        const matchedStr = (r.matchedHtfLevels || [])
          .map((m) => `${m.label} ${m.kind}`)
          .join(' ');
        const tfPair =
          r.bbExitTimeframe && r.highestHtfTimeframe
            ? `${r.bbExitTimeframe} ${r.highestHtfTimeframe} ${r.bbExitTimeframe}->${r.highestHtfTimeframe}`
            : '';
        const secStr =
          r.category === 'stocks' ? getStockSector(r.symbol, r.sector) || '' : '';
        const hay = `${r.symbol} ${r.displaySymbol} ${r.name || ''} ${secStr} ${
          r.atsState
        } ${tfPair} ${matchedStr} ${r.activeWallLabel} ${
          r.thesisHeadline
        }`.toUpperCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [
    activeStepFilters,
    matchesIndexFilter,
    matchesSectorFilter,
    matchesTimeframeFilter,
    monitoredSetups,
    onlyMonitored,
    sortedRows,
    tableSearch,
    transitionFilter,
    uiPreferences.directionFilter,
  ]);

  const displayedRows = filteredRows.slice(0, visibleLimit);
  const progressPct =
    progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;

  const presetsForCategory = UNIVERSE_PRESETS[activeCategory];
  const corePresets = presetsForCategory.filter((p) => p.group !== 'thematic');

  return (
    <div className="space-y-5">
      {/* Header & Market Toggle + Scan Controls */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-mono text-xl font-black tracking-tight text-slate-950 dark:text-white sm:text-2xl">
              <span className="text-amber-600 dark:text-amber-400">
                SmartBerg
              </span>{' '}
              <span>BB-EXIT SCREENER</span>
            </h1>
            <Badge variant="support" className="font-mono font-bold">
              BB EXIT + HTF S/R
            </Badge>
            {dataSource[activeCategory] === 'snapshot' ? (
              <Badge
                variant="sky"
                className="font-mono text-[10px] font-bold"
              >
                DAILY TAPE · INSTANT
              </Badge>
            ) : (
              snapshotReason && (
                <Badge
                  variant="amber"
                  title={`Daily snapshot fallback reason: ${snapshotReason}`}
                  className="font-mono text-[10px] cursor-help"
                >
                  LIVE FALLBACK ({snapshotReason.slice(0, 32)})
                </Badge>
              )
            )}
            {liveQuotesLoading[activeCategory] ? (
              <Badge
                variant="amber"
                className="font-mono text-[10px] font-bold animate-pulse"
              >
                ⚡ LIVE QUOTES...
              </Badge>
            ) : lastLiveQuotedAt[activeCategory] ? (
              <Badge
                variant="support"
                title="All assets re-scored in real time using live batch quotes (S/R Closeness + Didi Earliness)"
                className="font-mono text-[10px] font-bold"
              >
                ⚡ LIVE SCORED ·{' '}
                {new Date(
                  lastLiveQuotedAt[activeCategory]!
                ).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1.5 text-xs text-slate-600 dark:text-zinc-400 sm:text-sm">
            Snipes price exiting a Bollinger Band (
            <span className="text-emerald-700 dark:text-emerald-400 font-bold">
              Bottom = BUY
            </span>{' '}
            /{' '}
            <span className="text-rose-700 dark:text-rose-400 font-bold">
              Top = SELL
            </span>
            ) into strictly higher-timeframe{' '}
            <span className="font-semibold text-slate-800 dark:text-zinc-200">
              BB (Green=Sup / Red=Res), SAR, MM7, MM20, Jack, or Oggy
            </span>{' '}
            levels. Ranked by{' '}
            <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
              Conviction Score (0–100)
            </span>
            : Timeframes (25) + S/R Count (20) + S/R Closeness (15) + R/R 50/50
            (25) + Step & BB (15).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <MarketToggle
            value={activeCategory}
            onChange={(cat) => {
              if (isScanning) stopActiveScan();
              onSwitchCategory(cat);
            }}
          />

          <Button
            variant="default"
            size="sm"
            onClick={() => triggerGlobalAssetLookup()}
          >
            <Search className="h-3.5 w-3.5" />
            Snipe Ticker (⌘K)
          </Button>

          {rows.length > 0 && !isScanning && (
            <Button
              variant="outline"
              size="sm"
              disabled={liveQuotesLoading[activeCategory]}
              title="Fetch live batch quotes for every loaded asset (~2s) and re-score S/R Closeness + Didi Earliness live"
              onClick={() => {
                void refreshLiveQuotesForCategory(activeCategory);
              }}
            >
              <Zap
                className={cn(
                  'h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400',
                  liveQuotesLoading[activeCategory] && 'animate-pulse'
                )}
              />
              {liveQuotesLoading[activeCategory]
                ? 'Live Scoring...'
                : 'Live Re-Score'}
            </Button>
          )}

          {isScanning ? (
            <Button variant="destructive" size="sm" onClick={stopActiveScan}>
              <Square className="h-3.5 w-3.5" />
              Kill Scan
            </Button>
          ) : rows.length > 120 ? (
            <>
              <Button
                variant="outline"
                size="sm"
                title="Fetch live intraday prices & recalculate ATS scores for the Top 50 ranked setups via the live feed"
                onClick={() => {
                  const top50 = sortedRows.slice(0, 50).map((r) => r.symbol);
                  void runProgressiveUniverseScan(activeCategory, top50, false);
                }}
              >
                <RefreshCw className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                Refresh Top 50
              </Button>
              {filteredRows.length > 0 && filteredRows.length < rows.length && (
                <Button
                  variant="outline"
                  size="sm"
                  title="Live rescan only the assets currently matching your active filters (cancellable anytime with Kill Scan)"
                  onClick={() => {
                    const syms = filteredRows.map((r) => r.symbol);
                    void runProgressiveUniverseScan(activeCategory, syms, false);
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5 text-sky-600 dark:text-cyan-400" />
                  Rescan Filtered ({filteredRows.length.toLocaleString()})
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                title="Live rescan every asset in this universe progressively in batches (press Kill Scan to stop anytime)"
                onClick={() => {
                  const allSyms = rows.map((r) => r.symbol);
                  void runProgressiveUniverseScan(activeCategory, allSyms, false);
                }}
              >
                <RefreshCw className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                Rescan All ({rows.length.toLocaleString()})
              </Button>
              {snapshotCache[activeCategory] && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={snapshotLoading}
                  title="Reload latest daily post-close GitHub Actions snapshot"
                  onClick={() => void tryFetchSnapshot(activeCategory, true)}
                >
                  <RefreshCw
                    className={cn(
                      'h-3.5 w-3.5',
                      snapshotLoading && 'animate-spin'
                    )}
                  />
                  Reload Snapshot
                </Button>
              )}
            </>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const syms = getActiveSymbolsForCategory(activeCategory);
                void runProgressiveUniverseScan(activeCategory, syms, true);
              }}
            >
              <RefreshCw className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
              Live Rescan ({getActiveSymbolsForCategory(activeCategory).length})
            </Button>
          )}
        </div>
      </div>

      {/* Live Streaming Batch Progress Bar */}
      {isScanning && progress.total > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/80 p-3 space-y-2 dark:border-amber-500/45 dark:bg-amber-500/[0.07] dark:shadow-[0_0_20px_rgba(245,158,11,0.1)]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="text-amber-900 dark:text-amber-300 font-bold flex items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              SCANNING TAPE: {progress.completed} / {progress.total} assets (
              {progressPct}%)
            </span>
            <span className="text-slate-600 dark:text-zinc-400">
              Steps:{' '}
              <strong className="text-amber-700 dark:text-amber-400">
                {step1Count} S1
              </strong>{' '}
              ·{' '}
              <strong className="text-emerald-700 dark:text-emerald-400">
                {step2Count} S2
              </strong>{' '}
              ·{' '}
              <strong className="text-sky-700 dark:text-cyan-400">
                {step3Count} S3
              </strong>{' '}
              ·{' '}
              <strong className="text-violet-700 dark:text-violet-400">
                {step4Count} S4
              </strong>
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-amber-200 dark:bg-zinc-800">
            <div
              className="h-full bg-gradient-to-r from-amber-500 to-emerald-500 dark:to-emerald-400 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* KPI Summary Strip — All 4 Steps Strictly Ordered Step 1 -> Step 2 -> Step 3 -> Step 4 */}
      <div className="space-y-2">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <button
            type="button"
            onClick={() => toggleStepFilter(1)}
            title="Click to toggle Step 1 filter"
            className="text-left"
          >
            <Card
              className={cn(
                'transition-all hover:-translate-y-0.5 cursor-pointer border-amber-200 bg-gradient-to-br from-white to-amber-50/60 dark:border-amber-500/35 dark:from-[#0b0e14] dark:to-amber-950/20',
                activeStepFilters.includes(1) &&
                  'ring-2 ring-amber-500 border-amber-500 dark:ring-amber-400 dark:border-amber-400'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    STEP 1-2 • Wall + Didi
                  </p>
                  <p className="mt-1 text-2xl font-black font-mono text-amber-700 dark:text-amber-400">
                    {step1Count}{' '}
                    <span className="text-xs font-normal text-slate-500 dark:text-zinc-500">
                      (Candidate · Aggressive)
                    </span>
                  </p>
                </div>
                <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-amber-700 dark:bg-amber-500/15 dark:border-amber-500/40 dark:text-amber-400 dark:shadow-[0_0_12px_rgba(245,158,11,0.2)]">
                  <Layers className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </button>

          <button
            type="button"
            onClick={() => toggleStepFilter(2)}
            title="Click to toggle Step 2 filter"
            className="text-left"
          >
            <Card
              className={cn(
                'transition-all hover:-translate-y-0.5 cursor-pointer border-emerald-200 bg-gradient-to-br from-white to-emerald-50/60 dark:border-emerald-500/30 dark:from-[#0b0e14] dark:to-emerald-950/20',
                activeStepFilters.includes(2) &&
                  'ring-2 ring-emerald-500 border-emerald-500 dark:ring-emerald-400 dark:border-emerald-400'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    STEP 3 • Reversal Confirmed
                  </p>
                  <p className="mt-1 text-2xl font-black font-mono text-emerald-700 dark:text-emerald-400">
                    {step2Count}{' '}
                    <span className="text-xs font-normal text-slate-500 dark:text-zinc-500">
                      (Opposite BB Hook)
                    </span>
                  </p>
                </div>
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-emerald-700 dark:bg-emerald-500/15 dark:border-emerald-500/40 dark:text-emerald-400 dark:shadow-[0_0_12px_rgba(16,185,129,0.2)]">
                  <Activity className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </button>

          <button
            type="button"
            onClick={() => toggleStepFilter(3)}
            title="Click to toggle Step 3 filter"
            className="text-left"
          >
            <Card
              className={cn(
                'transition-all hover:-translate-y-0.5 cursor-pointer border-sky-200 bg-gradient-to-br from-white to-sky-50/60 dark:border-cyan-500/30 dark:from-[#0b0e14] dark:to-cyan-950/20',
                activeStepFilters.includes(3) &&
                  'ring-2 ring-sky-500 border-sky-500 dark:ring-cyan-400 dark:border-cyan-400'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    STEP 3 • TP1 (M7) Hit
                  </p>
                  <p className="mt-1 text-2xl font-black font-mono text-sky-700 dark:text-cyan-400">
                    {step3Count}{' '}
                    <span className="text-xs font-normal text-slate-500 dark:text-zinc-500">
                      (Bille 1 · M7 Target)
                    </span>
                  </p>
                </div>
                <div className="rounded-lg bg-sky-50 border border-sky-200 p-2.5 text-sky-700 dark:bg-cyan-500/15 dark:border-cyan-500/40 dark:text-cyan-400 dark:shadow-[0_0_12px_rgba(34,211,238,0.2)]">
                  <Target className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </button>

          <button
            type="button"
            onClick={() => toggleStepFilter(4)}
            title="Click to toggle Step 4 filter"
            className="text-left"
          >
            <Card
              className={cn(
                'transition-all hover:-translate-y-0.5 cursor-pointer border-violet-200 bg-gradient-to-br from-white to-violet-50/60 dark:border-violet-500/30 dark:from-[#0b0e14] dark:to-violet-950/20',
                activeStepFilters.includes(4) &&
                  'ring-2 ring-violet-500 border-violet-500 dark:ring-violet-400 dark:border-violet-400'
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    STEP 4 • TP2 (M20) Hit
                  </p>
                  <p className="mt-1 text-2xl font-black font-mono text-violet-700 dark:text-violet-400">
                    {step4Count}{' '}
                    <span className="text-xs font-normal text-slate-500 dark:text-zinc-500">
                      (Bille 2 · M20 Target)
                    </span>
                  </p>
                </div>
                <div className="rounded-lg bg-violet-50 border border-violet-200 p-2.5 text-violet-700 dark:bg-violet-500/15 dark:border-violet-500/40 dark:text-violet-400 dark:shadow-[0_0_12px_rgba(167,139,250,0.2)]">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
              </CardContent>
            </Card>
          </button>
        </div>

        {/* Compact Tape Telemetry Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/90 bg-slate-50/80 px-3.5 py-2 font-mono text-xs text-slate-600 dark:border-zinc-800/80 dark:bg-[#090c12] dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Flow:{' '}
              <strong className="text-emerald-700 dark:text-emerald-400">
                {activeBuySellCounts.buy} BUY
              </strong>{' '}
              <span className="text-slate-300 dark:text-zinc-600">/</span>{' '}
              <strong className="text-rose-700 dark:text-rose-400">
                {activeBuySellCounts.sell} SELL
              </strong>
            </span>
            <span className="text-slate-300 dark:text-zinc-700">|</span>
            <span>
              Total Active (S1–S4):{' '}
              <strong className="text-slate-900 dark:text-white">
                {step1Count + step2Count + step3Count + step4Count}
              </strong>
            </span>
            <span className="text-slate-300 dark:text-zinc-700">|</span>
            <span>
              Showing:{' '}
              <strong className="text-slate-900 dark:text-white">
                {filteredRows.length.toLocaleString()}
              </strong>{' '}
              of {rows.length.toLocaleString()} scanned
            </span>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-zinc-500">
            {scannedTimestamp
              ? `Updated ${new Date(scannedTimestamp).toLocaleTimeString()}`
              : 'Scanning...'}
          </span>
        </div>
      </div>

      {/* Universe Selector + State Filter + Sort Controls */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-zinc-800/90 dark:bg-[#0b0e14]/95 dark:shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400/90">
              Universe:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {corePresets.map((preset) => {
                const active = currentPresetId === preset.id;
                const liveCount = getPresetCount(activeCategory, preset.id);
                const cleanBaseLabel = preset.label.replace(/\s*\(\d+\)\s*$/, '');
                const displayLabel =
                  liveCount !== null && liveCount > 0
                    ? `${cleanBaseLabel} (${liveCount.toLocaleString()})`
                    : preset.label;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.description}
                    onClick={() => {
                      if (isScanning) stopActiveScan();
                      setUniversePreset(activeCategory, preset.id);
                    }}
                    className={cn(
                      'rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition-colors',
                      active
                        ? 'border-amber-500 bg-amber-50 text-amber-900 shadow-sm dark:bg-amber-500/15 dark:text-amber-300 dark:shadow-[0_0_10px_rgba(245,158,11,0.18)]'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-zinc-800 dark:bg-[#10141f] dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100'
                    )}
                  >
                    {displayLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={(e) => void handleAddSingleTicker(e)}
            className="flex w-full max-w-sm items-center gap-2"
          >
            <Input
              value={tickerInput}
              onChange={(e) => setTickerInput(e.target.value)}
              placeholder={CATEGORY_PLACEHOLDERS[activeCategory]}
              className="font-mono text-xs h-8"
            />
            <Button
              type="submit"
              size="sm"
              disabled={!tickerInput.trim()}
              className="shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </Button>
          </form>
        </div>

        {/* Real GICS Sector Filter Across ALL Stocks (S&P 500 + STOXX 600 + Russell 2000) */}
        {activeCategory === 'stocks' && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 dark:border-zinc-800/80 pt-2.5">
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mr-0.5">
              Sector:
            </span>
            <button
              type="button"
              onClick={() => clearSectorFilters()}
              className={cn(
                'rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold transition-colors',
                activeSectorFilters.length === 0
                  ? 'border-slate-900 bg-slate-900 text-white shadow-sm dark:border-zinc-100 dark:bg-zinc-100 dark:text-black'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100'
              )}
            >
              All Sectors
            </button>
            {ALL_STOCK_SECTORS.map((sector) => {
              const isOn = activeSectorFilters.includes(sector);
              const count = sectorActiveCounts[sector] ?? 0;
              return (
                <button
                  key={sector}
                  type="button"
                  title={`Filter all stocks in ${sector} (${count} active setup${count === 1 ? '' : 's'})`}
                  onClick={() => toggleSectorFilter(sector)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold transition-colors',
                    isOn
                      ? 'border-sky-600 bg-sky-600 text-white shadow-sm dark:border-cyan-400 dark:bg-cyan-400 dark:text-black dark:shadow-[0_0_10px_rgba(34,211,238,0.28)]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950 dark:border-zinc-800 dark:bg-[#0d111a] dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:text-white'
                  )}
                >
                  <span>{SECTOR_SHORT_LABELS[sector]}</span>
                  <span
                    className={cn(
                      'rounded px-1 font-mono text-[10px] font-extrabold',
                      isOn
                        ? 'bg-sky-800/70 text-white dark:bg-black/25 dark:text-black'
                        : 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-cyan-300'
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Index Filter Toggles (Stocks) + Step 1 / Step 2 Toggles + Direction + Sort + Search */}
        <div className="flex flex-col gap-2.5 border-t border-slate-200 dark:border-zinc-800 pt-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            {/* Index Filter Toggles */}
            {activeCategory === 'stocks' && (
              <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
                <span className="px-2 font-mono text-[11px] font-bold uppercase text-slate-500 dark:text-zinc-500">
                  Index:
                </span>
                <button
                  type="button"
                  onClick={() => clearIndexFilters()}
                  className={cn(
                    'rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                    activeIndexFilters.length === 0
                      ? 'bg-slate-900 text-white shadow-sm dark:bg-zinc-100 dark:text-black'
                      : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                  )}
                >
                  All
                </button>
                {(
                  [
                    {
                      id: 'sp500',
                      label: 'S&P 500',
                      count: indexActiveCounts.sp500,
                    },
                    {
                      id: 'stoxx600',
                      label: '🇪🇺 STOXX 600',
                      count: indexActiveCounts.stoxx600,
                    },
                    {
                      id: 'russell2000',
                      label: '🇺🇸 Russell 2000',
                      count: indexActiveCounts.russell2000,
                    },
                  ] as Array<{
                    id: StockIndexFilter;
                    label: string;
                    count: number;
                  }>
                ).map((idxOpt) => {
                  const isOn = activeIndexFilters.includes(idxOpt.id);
                  return (
                    <button
                      key={idxOpt.id}
                      type="button"
                      onClick={() => toggleIndexFilter(idxOpt.id)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                        isOn
                          ? 'bg-sky-600 text-white shadow-sm dark:bg-cyan-400 dark:text-black dark:shadow-[0_0_10px_rgba(34,211,238,0.3)]'
                          : 'bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white'
                      )}
                    >
                      <span>{idxOpt.label}</span>
                      <span
                        className={cn(
                          'rounded px-1 font-mono text-[10px] font-extrabold',
                          isOn
                            ? 'bg-sky-800/70 text-white dark:bg-black/25 dark:text-black'
                            : 'bg-slate-200/80 text-slate-600 dark:bg-zinc-800 dark:text-cyan-300'
                        )}
                      >
                        {idxOpt.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Dedicated Step 1, Step 2, Step 3 & Step 4 Multi-Select Toggles */}
            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
              <span className="px-2 font-mono text-[11px] font-bold uppercase text-slate-500 dark:text-zinc-500">
                Steps:
              </span>
              <button
                type="button"
                onClick={() => clearStepFilters()}
                className={cn(
                  'rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                  activeStepFilters.length === 0
                    ? 'bg-slate-900 text-white shadow-sm dark:bg-zinc-100 dark:text-black'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                )}
              >
                All
              </button>
              {(
                [
                  {
                    step: 1 as StepNumber,
                    label: 'S1-2',
                    title: 'Step 1-2: HTF Wall + Didi (Candidate BB exit into HTF S/R)',
                    count: step1Count,
                    onClass:
                      'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_12px_rgba(245,158,11,0.35)]',
                    countOffClass:
                      'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
                    countOnClass: 'bg-black/20 text-black',
                  },
                  {
                    step: 2 as StepNumber,
                    label: 'S3',
                    title: 'Step 3: Reversal Confirmed (Opposite BB hooked inward, TP1 open)',
                    count: step2Count,
                    onClass:
                      'bg-emerald-600 text-white shadow-sm dark:bg-emerald-400 dark:text-black dark:shadow-[0_0_12px_rgba(52,211,153,0.35)]',
                    countOffClass:
                      'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
                    countOnClass:
                      'bg-emerald-800/60 text-white dark:bg-black/25 dark:text-black',
                  },
                  {
                    step: 3 as StepNumber,
                    label: 'S3·M7',
                    title: 'Step 3 + TP1 (M7 / Bille 1) Hit on trigger timeframe',
                    count: step3Count,
                    onClass:
                      'bg-sky-600 text-white shadow-sm dark:bg-cyan-400 dark:text-black dark:shadow-[0_0_12px_rgba(34,211,238,0.35)]',
                    countOffClass:
                      'bg-sky-100 text-sky-800 dark:bg-cyan-500/20 dark:text-cyan-300',
                    countOnClass:
                      'bg-sky-800/60 text-white dark:bg-black/25 dark:text-black',
                  },
                  {
                    step: 4 as StepNumber,
                    label: 'S4',
                    title: 'Step 4: TP2 (M20 / Bille 2) Hit on trigger timeframe',
                    count: step4Count,
                    onClass:
                      'bg-violet-600 text-white shadow-sm dark:bg-violet-400 dark:text-black dark:shadow-[0_0_12px_rgba(167,139,250,0.35)]',
                    countOffClass:
                      'bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-300',
                    countOnClass:
                      'bg-violet-800/60 text-white dark:bg-black/25 dark:text-black',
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
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                      isOn
                        ? opt.onClass
                        : 'bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white'
                    )}
                  >
                    <span>
                      {isOn ? '✓ ' : ''}
                      {opt.label}
                    </span>
                    <span
                      className={cn(
                        'rounded px-1 font-mono text-[10px] font-extrabold',
                        isOn ? opt.countOnClass : opt.countOffClass
                      )}
                    >
                      {opt.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Monitored Watchlist & Daily Transitions Filter */}
            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
              <button
                type="button"
                title="Show only setups you pinned to your Monitored watchlist"
                onClick={() => setOnlyMonitored((v) => !v)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                  onlyMonitored
                    ? 'bg-amber-500 text-black shadow-sm'
                    : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800'
                )}
              >
                <Pin className={cn('h-3 w-3', onlyMonitored && 'fill-current')} />
                <span>Monitored</span>
                <span
                  className={cn(
                    'rounded px-1 text-[10px] font-extrabold',
                    onlyMonitored
                      ? 'bg-black/20 text-black'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  )}
                >
                  {monitoredCountForCategory}
                </span>
              </button>

              {todayTransitionCounts.today > 0 && (
                <>
                  <button
                    type="button"
                    title="Filter to setups that triggered or upgraded step today vs yesterday's snapshot"
                    onClick={() =>
                      setTransitionFilter((prev) =>
                        prev === 'TODAY' ? 'ALL' : 'TODAY'
                      )
                    }
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                      transitionFilter === 'TODAY'
                        ? 'bg-sky-600 text-white shadow-sm dark:bg-cyan-400 dark:text-black'
                        : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800'
                    )}
                  >
                    <span>Today</span>
                    <span className="rounded bg-black/15 px-1 text-[10px] font-extrabold">
                      {todayTransitionCounts.today}
                    </span>
                  </button>
                  {todayTransitionCounts.upS2 > 0 && (
                    <button
                      type="button"
                      title="Show only setups that just upgraded to Step 2 today"
                      onClick={() =>
                        setTransitionFilter((prev) =>
                          prev === 'UP_S2' ? 'ALL' : 'UP_S2'
                        )
                      }
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                        transitionFilter === 'UP_S2'
                          ? 'bg-emerald-600 text-white shadow-sm dark:bg-emerald-400 dark:text-black'
                          : 'bg-white text-slate-700 hover:bg-slate-50 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800'
                      )}
                    >
                      <span>→S3</span>
                      <span className="rounded bg-black/15 px-1 text-[10px] font-extrabold">
                        {todayTransitionCounts.upS2}
                      </span>
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Timeframe Filter (BB Exit Trigger TF or Backing HTF Wall) */}
            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
              <button
                type="button"
                title="Click to switch timeframe filter between BB-Exit trigger timeframe and Higher-Timeframe (HTF) S/R wall"
                onClick={() =>
                  setTimeframeFilterScope(
                    timeframeScope === 'TRIGGER' ? 'HTF' : 'TRIGGER'
                  )
                }
                className="rounded px-2 py-1 font-mono text-[10px] font-extrabold uppercase tracking-wider text-amber-700 hover:bg-amber-100/70 dark:text-amber-400 dark:hover:bg-amber-500/15 transition-colors"
              >
                {timeframeScope === 'TRIGGER' ? 'TF (BB Exit):' : 'TF (HTF Wall):'}
              </button>
              <button
                type="button"
                onClick={() => clearTimeframeFilters()}
                className={cn(
                  'rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                  activeTimeframeFilters.length === 0
                    ? 'bg-slate-900 text-white shadow-sm dark:bg-zinc-100 dark:text-black'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                )}
              >
                All
              </button>
              {(timeframeScope === 'TRIGGER'
                ? TRIGGER_TF_OPTIONS
                : HTF_WALL_TF_OPTIONS
              ).map((tf) => {
                const isOn = activeTimeframeFilters.includes(tf);
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => toggleTimeframeFilter(tf)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                      isOn
                        ? 'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_10px_rgba(245,158,11,0.3)]'
                        : 'bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950 dark:bg-[#10141f] dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white'
                    )}
                  >
                    <span>{tf}</span>
                    <span
                      className={cn(
                        'rounded px-1 font-mono text-[10px] font-extrabold',
                        isOn
                          ? 'bg-black/20 text-black'
                          : 'bg-slate-200/80 text-slate-600 dark:bg-zinc-800 dark:text-amber-300'
                      )}
                    >
                      {timeframeCounts[tf]}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Buy / Sell Direction Filter */}
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'LONG', label: 'Buy Only' },
                  { id: 'SHORT', label: 'Sell Only' },
                ] as Array<{ id: DirectionFilter; label: string }>
              ).map((opt) => {
                const active = uiPreferences.directionFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDirectionFilter(opt.id)}
                    className={cn(
                      'rounded-md px-2 py-1 font-mono text-xs font-bold transition-colors',
                      active
                        ? opt.id === 'LONG'
                          ? 'bg-emerald-600 text-white dark:bg-emerald-400 dark:text-black shadow-sm'
                          : opt.id === 'SHORT'
                          ? 'bg-rose-600 text-white dark:bg-rose-500 shadow-sm'
                          : 'bg-white text-slate-900 dark:bg-zinc-100 dark:text-black shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Explicit Sort Mode Selector */}
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-zinc-800 dark:bg-[#080a0f]">
              <span className="px-2 font-mono text-[11px] font-bold uppercase text-slate-500 dark:text-zinc-500 flex items-center gap-1">
                <ArrowDownUp className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                Sort:
              </span>
              {(
                [
                  { id: 'STATE', label: 'Score ↓' },
                  { id: 'CLUSTER', label: 'S/R Count ↓' },
                  { id: 'RISK', label: 'Earliest (Didi) ↑' },
                ] as Array<{ id: ScreenerSortKey; label: string }>
              ).map((sOpt) => {
                const active = activeSort === sOpt.id;
                return (
                  <button
                    key={sOpt.id}
                    type="button"
                    onClick={() => setSortBy(sOpt.id)}
                    className={cn(
                      'rounded-md px-2.5 py-1 font-mono text-xs font-bold transition-colors',
                      active
                        ? 'bg-amber-500 text-black shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                    )}
                  >
                    {sOpt.label}
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-amber-600 dark:text-amber-400/80" />
              <Input
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Filter ticker, sector or state..."
                className="h-7 pl-8 text-xs font-mono"
              />
            </div>
          </div>
        </div>
      </div>

      {scanError && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 font-mono text-xs text-amber-900 dark:border-amber-500/45 dark:bg-amber-500/10 dark:text-amber-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{scanError}</span>
        </div>
      )}

      {/* Main Smartberg Screener Table */}
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Ticker &amp; Live Price</TableHead>
              <TableHead>
                <button
                  type="button"
                  onClick={() => setSortBy('STATE')}
                  className="inline-flex items-center gap-1 font-bold hover:text-amber-700 dark:hover:text-amber-300"
                >
                  Score &amp; BB Exit → HTF
                  {activeSort === 'STATE' && <span>↓</span>}
                </button>
              </TableHead>
              <TableHead>
                <button
                  type="button"
                  onClick={() => setSortBy('CLUSTER')}
                  className="inline-flex items-center gap-1 font-bold hover:text-amber-700 dark:hover:text-amber-300"
                >
                  S/R Count &amp; Levels (BB/SAR/MM/J/O)
                  {activeSort === 'CLUSTER' && <span>↓</span>}
                </button>
              </TableHead>
              <TableHead>
                <button
                  type="button"
                  onClick={() => setSortBy('RISK')}
                  className="inline-flex items-center gap-1 font-bold hover:text-amber-700 dark:hover:text-amber-300"
                >
                  Risk to Didi (%)
                  {activeSort === 'RISK' && <span>↑</span>}
                </button>
              </TableHead>
              <TableHead>
                Unbroken MTF Horizons (D · W · M · 3M · 6M · 12M)
              </TableHead>
              <TableHead className="text-right">Details / Charts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isScanning && rows.length === 0 ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <TableRow key={idx} className="animate-pulse">
                  <TableCell colSpan={6} className="py-5">
                    <div className="h-5 w-full rounded bg-slate-100 dark:bg-zinc-800/70" />
                  </TableCell>
                </TableRow>
              ))
            ) : displayedRows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-12 text-center font-mono text-slate-500 dark:text-zinc-500"
                >
                  No assets match the current state filter. Switch to &ldquo;All&rdquo;
                  to inspect every scanned ticker.
                </TableCell>
              </TableRow>
            ) : (
              displayedRows.map((row) => {
                const isPositive24h = row.change24hPct >= 0;
                const isExpanded = expandedSymbol === row.symbol;
                const isSell = row.setupSide === 'SELL';
                const isActive = isAnyStepState(row.atsState);
                const rowStep = getSetupStepNumber(row.atsState);
                const badgeInfo = getStateBadgeStyle(
                  row.atsState,
                  row.setupSide
                );

                return (
                  <React.Fragment key={row.symbol}>
                    <TableRow
                      onClick={() =>
                        onSelectCandidate(row.symbol, row.category)
                      }
                      className={cn(
                        'cursor-pointer group transition-colors',
                        row.atsState === 'STEP 2: REVERSAL CONFIRMED'
                          ? isSell
                            ? 'bg-rose-50/45 hover:bg-rose-50/80 dark:bg-rose-500/[0.06] dark:hover:bg-rose-500/[0.12]'
                            : 'bg-emerald-50/45 hover:bg-emerald-50/80 dark:bg-emerald-500/[0.06] dark:hover:bg-emerald-500/[0.12]'
                          : row.atsState === 'STEP 1: THE WALL'
                          ? 'bg-amber-50/40 hover:bg-amber-50/80 dark:bg-amber-500/[0.05] dark:hover:bg-amber-500/[0.11]'
                          : row.atsState === 'STEP 3: TP1 (M7) HIT'
                          ? 'bg-sky-50/35 hover:bg-sky-50/75 dark:bg-cyan-500/[0.05] dark:hover:bg-cyan-500/[0.11]'
                          : row.atsState === 'STEP 4: TP2 (M20) HIT'
                          ? 'bg-violet-50/35 hover:bg-violet-50/75 dark:bg-violet-500/[0.05] dark:hover:bg-violet-500/[0.11]'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-800/45'
                      )}
                    >
                      {/* 1. Ticker & Live Price */}
                      <TableCell className="align-top">
                        <div>
                          <div className="flex items-center gap-1.5">
                            {(() => {
                              const pinned =
                                monitoredSetups[
                                  monitoredKey(row.category, row.symbol)
                                ];
                              return (
                                <button
                                  type="button"
                                  title={
                                    pinned
                                      ? `Pinned @ ${formatPrice(
                                          pinned.entryPrice,
                                          row.category
                                        )} — click to unpin`
                                      : 'Pin to Monitored watchlist'
                                  }
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleMonitoredSetup(row);
                                  }}
                                  className={cn(
                                    'rounded p-0.5 transition-colors',
                                    pinned
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-slate-300 hover:text-amber-600 dark:text-zinc-700 dark:hover:text-amber-400'
                                  )}
                                >
                                  <Pin
                                    className={cn(
                                      'h-3.5 w-3.5',
                                      pinned && 'fill-current'
                                    )}
                                  />
                                </button>
                              );
                            })()}
                            <span className="font-mono text-sm font-black text-slate-950 group-hover:text-amber-700 dark:text-white dark:group-hover:text-amber-400 transition-colors">
                              {row.displaySymbol}
                            </span>
                            {isActive && (
                              <Badge
                                variant={isSell ? 'resistance' : 'support'}
                                className="text-[9px] px-1.5 py-0 font-mono font-bold"
                              >
                                {row.setupSide}
                              </Badge>
                            )}
                          </div>
                          {row.name && (
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate max-w-[155px]">
                              {row.name}
                            </p>
                          )}
                          {row.category === 'stocks' &&
                            (() => {
                              const sec = getStockSector(row.symbol, row.sector);
                              return sec ? (
                                <span className="mt-0.5 inline-block rounded border border-slate-200 bg-slate-50 px-1.5 py-0 font-mono text-[9px] font-semibold text-slate-500 dark:border-zinc-800 dark:bg-zinc-900/90 dark:text-zinc-400">
                                  {SECTOR_SHORT_LABELS[sec]}
                                </span>
                              ) : null;
                            })()}
                          <div className="mt-1 flex items-center gap-1.5 font-mono text-xs">
                            <span className="text-slate-900 dark:text-zinc-100 font-bold">
                              {formatPrice(row.livePrice, row.category)}
                            </span>
                            <span
                              className={cn(
                                'text-[11px] font-bold',
                                isPositive24h
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-700 dark:text-rose-400'
                              )}
                            >
                              {isPositive24h ? '+' : ''}
                              {row.change24hPct.toFixed(2)}%
                            </span>
                          </div>
                        </div>
                      </TableCell>

                      {/* 2. Prominent Score + BB Exit -> HTF S/R Column */}
                      <TableCell className="align-top max-w-[310px]">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isActive && (
                              <span
                                title={`Score ${row.setupConfidenceScore}/100 — Timeframes: ${row.scoreBreakdown?.timeframePts ?? 0}/25 · S/R Count: ${row.scoreBreakdown?.srCountPts ?? 0}/20 · S/R Closeness: ${row.scoreBreakdown?.srClosenessPts ?? 0}/15 (nearest ${(row.scoreBreakdown?.nearestSrDistPct ?? 0).toFixed(2)}%) · R/R 50/50: ${row.scoreBreakdown?.rrPts ?? row.scoreBreakdown?.earlinessPts ?? 0}/25 (${(row.scoreBreakdown?.blendedRR ?? 0).toFixed(2)}R) · Step & BB: ${row.scoreBreakdown?.bbDivergencePts ?? 0}/15`}
                                className={cn(
                                  'inline-flex items-center rounded px-2 py-0.5 font-mono text-xs font-black',
                                  row.setupConfidenceScore >= 75
                                    ? 'bg-emerald-600 text-white dark:bg-emerald-400 dark:text-black'
                                    : row.setupConfidenceScore >= 50
                                    ? 'bg-amber-500 text-black'
                                    : 'bg-slate-700 text-white dark:bg-zinc-700 dark:text-zinc-100'
                                )}
                              >
                                {row.setupConfidenceScore}/100
                              </span>
                            )}
                            {rowStep !== null && (
                              <Badge
                                variant={badgeInfo.variant}
                                className={cn(
                                  'font-mono text-[10px] font-extrabold px-1.5 py-0.5',
                                  rowStep === 4 &&
                                    'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/50 dark:bg-violet-500/15 dark:text-violet-300'
                                )}
                              >
                                {rowStep === 1
                                  ? 'S1-2'
                                  : rowStep === 2
                                  ? 'S3'
                                  : rowStep === 3
                                  ? 'S3·M7'
                                  : 'S4'}
                              </Badge>
                            )}
                            {isActive &&
                              row.bbExitTimeframe &&
                              row.highestHtfTimeframe && (
                                <span
                                  className={cn(
                                    'inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-extrabold',
                                    isSell
                                      ? 'border-rose-400 bg-rose-600 text-white dark:border-rose-500/60 dark:bg-rose-500/20 dark:text-rose-200'
                                      : 'border-emerald-500 bg-emerald-600 text-white dark:border-emerald-500/60 dark:bg-emerald-500/20 dark:text-emerald-200'
                                  )}
                                >
                                  {row.bbExitTimeframe} BB →{' '}
                                  {row.highestHtfTimeframe}{' '}
                                  {isSell ? 'RES' : 'SUP'}
                                </span>
                              )}
                            {!isActive && (
                              <Badge
                                variant={badgeInfo.variant}
                                className="font-mono text-[10px] font-bold px-1.5 py-0.5"
                              >
                                {row.atsState}
                              </Badge>
                            )}
                            {isActive &&
                              row.setupTransition &&
                              row.setupTransition !== 'ONGOING' && (
                                <span
                                  className={cn(
                                    'inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[9px] font-black uppercase',
                                    row.setupTransition === 'UP_S2'
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/40'
                                      : row.setupTransition === 'NEW_S1'
                                      ? 'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/40'
                                      : 'bg-sky-100 text-sky-800 border border-sky-300 dark:bg-cyan-500/20 dark:text-cyan-300 dark:border-cyan-500/40'
                                  )}
                                >
                                  {row.setupTransition === 'NEW_S1'
                                    ? 'NEW'
                                    : row.setupTransition === 'UP_S2'
                                    ? '→S3'
                                    : row.setupTransition === 'UP_S3'
                                    ? '→M7'
                                    : '→S4'}
                                </span>
                              )}
                            {isActive &&
                              typeof row.setupAgeBars === 'number' &&
                              row.setupAgeBars > 0 && (
                                <span
                                  title={
                                    row.setupStartedAt
                                      ? `Setup started ${row.setupStartedAt}`
                                      : undefined
                                  }
                                  className="font-mono text-[9px] font-semibold text-slate-400 dark:text-zinc-500"
                                >
                                  {row.setupAgeBars}
                                  {row.bbExitTimeframe?.toLowerCase()}
                                </span>
                              )}
                          </div>
                          {isActive &&
                            row.activeTfSetups &&
                            row.activeTfSetups.length > 1 && (
                              <div className="flex flex-wrap items-center gap-1 font-mono text-[9px]">
                                <span className="text-slate-400 dark:text-zinc-500 uppercase">
                                  MTF:
                                </span>
                                {row.activeTfSetups.map((s) => (
                                  <span
                                    key={`${s.tf}-${s.step}`}
                                    className="rounded border border-slate-200 bg-slate-50 px-1 py-0 font-bold text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                  >
                                    {s.tf}:
                                    {s.step === 1
                                      ? 'S1-2'
                                      : s.step === 2
                                      ? 'S3'
                                      : s.step === 3
                                      ? 'S3·M7'
                                      : 'S4'}
                                  </span>
                                ))}
                              </div>
                            )}
                          {(() => {
                            const pinned =
                              monitoredSetups[
                                monitoredKey(row.category, row.symbol)
                              ];
                            if (!pinned || pinned.entryPrice <= 0) return null;
                            const pnlPct =
                              ((row.livePrice - pinned.entryPrice) /
                                pinned.entryPrice) *
                              100 *
                              (pinned.side === 'SELL' ? -1 : 1);
                            return (
                              <div className="font-mono text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                📌 Pinned @{' '}
                                {formatPrice(pinned.entryPrice, row.category)} (
                                {pnlPct >= 0 ? '+' : ''}
                                {pnlPct.toFixed(1)}%)
                              </div>
                            );
                          })()}
                          {isActive && row.scoreBreakdown && (
                            <div className="text-[10px] font-mono text-slate-500 dark:text-zinc-500">
                              TF {row.scoreBreakdown.timeframePts} · S/R{' '}
                              {row.scoreBreakdown.srCountPts} · Near{' '}
                              {row.scoreBreakdown.srClosenessPts ?? 0} · R/R{' '}
                              {row.scoreBreakdown.rrPts ??
                                row.scoreBreakdown.earlinessPts}
                              {row.scoreBreakdown.blendedRR &&
                              row.scoreBreakdown.blendedRR > 0
                                ? ` (${row.scoreBreakdown.blendedRR.toFixed(1)}R)`
                                : ''}{' '}
                              · Step/BB {row.scoreBreakdown.bbDivergencePts}
                            </div>
                          )}
                          <p className="text-xs text-slate-700 dark:text-zinc-300 leading-snug line-clamp-2">
                            {row.thesisHeadline}
                          </p>
                        </div>
                      </TableCell>

                      {/* 3. Matched Higher-TF S/R Levels Column */}
                      <TableCell className="align-top">
                        <div className="space-y-1.5 font-mono">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                'inline-flex items-center rounded border px-2 py-0.5 text-xs font-extrabold',
                                row.ClusterDensityCount >= 2
                                  ? 'border-emerald-400 bg-emerald-100 text-emerald-900 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                                  : row.ClusterDensityCount >= 1
                                  ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-cyan-500/45 dark:bg-cyan-500/15 dark:text-cyan-300'
                                  : 'border-slate-200 bg-slate-100 text-slate-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500'
                              )}
                            >
                              {row.ClusterDensityCount}{' '}
                              {isSell
                                ? row.ClusterDensityCount === 1
                                  ? 'Resistance'
                                  : 'Resistances'
                                : row.ClusterDensityCount === 1
                                ? 'Support'
                                : 'Supports'}
                            </span>
                          </div>
                          {row.matchedHtfLevels &&
                          row.matchedHtfLevels.length > 0 ? (
                            <div className="flex flex-wrap gap-1 max-w-[210px]">
                              {row.matchedHtfLevels.slice(0, 4).map((lvl, idx) => {
                                const signedPct =
                                  row.livePrice > 0
                                    ? ((lvl.price - row.livePrice) /
                                        row.livePrice) *
                                      100
                                    : 0;
                                const pctStr = `${signedPct >= 0 ? '+' : ''}${signedPct.toFixed(1)}%`;
                                return (
                                  <span
                                    key={`${lvl.label}-${idx}`}
                                    title={`${lvl.label} @ ${formatPrice(
                                      lvl.price,
                                      row.category
                                    )} (${pctStr} from current price)`}
                                    className={cn(
                                      'rounded border px-1.5 py-0.5 text-[10px] font-bold',
                                      lvl.kind === 'Oggy'
                                        ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-500/50 dark:bg-blue-500/15 dark:text-blue-300'
                                        : lvl.kind === 'SAR'
                                        ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-300'
                                        : lvl.kind === 'MM7' ||
                                          lvl.kind === 'MM20'
                                        ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-cyan-500/45 dark:bg-cyan-500/15 dark:text-cyan-300'
                                        : isSell
                                        ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/50 dark:bg-rose-500/15 dark:text-rose-300'
                                        : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                                    )}
                                  >
                                    {lvl.label}{' '}
                                    <span className="opacity-80">{pctStr}</span>
                                  </span>
                                );
                              })}
                              {row.matchedHtfLevels.length > 4 && (
                                <span className="text-[10px] text-slate-500 dark:text-zinc-500">
                                  +{row.matchedHtfLevels.length - 4}
                                </span>
                              )}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-500 dark:text-zinc-500">
                              No HTF S/R match
                            </div>
                          )}
                        </div>
                      </TableCell>

                      {/* 4. Risk to Didi (%) Column */}
                      <TableCell className="align-top">
                        <div className="space-y-1 font-mono text-xs min-w-[135px]">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                'text-sm font-black',
                                row.atsState === 'INVALIDATED'
                                  ? 'text-rose-700 dark:text-rose-400 line-through'
                                  : row.RiskToDidi <= 0.75
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : row.RiskToDidi <= 1.75
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-700 dark:text-zinc-300'
                              )}
                            >
                              {row.RiskToDidi.toFixed(2)}%
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-zinc-500">
                            Didi:{' '}
                            <span className="font-semibold text-slate-800 dark:text-zinc-200">
                              {formatPrice(row.didiPrice, row.category)}
                            </span>
                          </div>
                        </div>
                      </TableCell>

                      {/* 5. Unbroken MTF Horizons */}
                      <TableCell className="align-top">
                        <div className="grid grid-cols-3 gap-1 sm:grid-cols-6 min-w-[250px]">
                          {ALL_TIMEFRAMES.map((tf) => {
                            const h = row.horizonMatrix[tf];
                            if (
                              !h ||
                              (h.greenCount === 0 && h.redCount === 0)
                            ) {
                              return (
                                <div
                                  key={tf}
                                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-center font-mono text-[10px] text-slate-400 dark:border-zinc-800/80 dark:bg-[#0d111a] dark:text-zinc-600"
                                >
                                  <div>{tf}</div>
                                  <div>—</div>
                                </div>
                              );
                            }

                            const hasTouch = h.wallTouches.length > 0;
                            const touchPolarity = h.wallTouches[0]?.polarity;
                            const hasOggyTouch = h.wallTouches.some(
                              (w) => w.family === 'Oggy'
                            );

                            return (
                              <div
                                key={tf}
                                title={`${tf} Unbroken Lines — Support (${
                                  h.greenCount
                                }): ${
                                  h.greenLines.join(', ') || 'None'
                                } | Resistance (${h.redCount}): ${
                                  h.redLines.join(', ') || 'None'
                                } | Blue Oggy: ${h.oggyCount}`}
                                className={cn(
                                  'rounded border px-1.5 py-1 text-center font-mono text-[10px] transition-colors',
                                  hasTouch
                                    ? hasOggyTouch
                                      ? 'border-blue-500 bg-blue-50 text-blue-950 ring-1 ring-blue-300 dark:border-blue-400 dark:bg-blue-500/20 dark:text-blue-100 dark:ring-blue-400/50'
                                      : touchPolarity === 'GREEN'
                                      ? 'border-emerald-500 bg-emerald-100 text-emerald-950 ring-1 ring-emerald-400 dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-emerald-100 dark:ring-emerald-400/50'
                                      : 'border-rose-500 bg-rose-100 text-rose-950 ring-1 ring-rose-400 dark:border-rose-400 dark:bg-rose-500/20 dark:text-rose-100 dark:ring-rose-400/50'
                                    : 'border-slate-200 bg-white text-slate-800 dark:border-zinc-800 dark:bg-[#10141f] dark:text-zinc-300'
                                )}
                              >
                                <div className="font-bold text-[10px] flex items-center justify-center gap-0.5">
                                  <span>{tf}</span>
                                  {hasTouch && (
                                    <span className="text-amber-600 dark:text-amber-300">
                                      ★
                                    </span>
                                  )}
                                </div>
                                <div className="text-[9px] tracking-tighter font-bold">
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    {h.greenCount}G
                                  </span>
                                  <span className="text-slate-300 dark:text-zinc-600">
                                    /
                                  </span>
                                  <span className="text-rose-700 dark:text-rose-400">
                                    {h.redCount}R
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500 dark:text-zinc-500 font-mono">
                          <span>{row.volatilitySignal}</span>
                        </div>
                      </TableCell>

                      {/* 6. Gatekeeper Details & Open Charts */}
                      <TableCell className="align-top text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedSymbol((prev) =>
                                prev === row.symbol ? null : row.symbol
                              );
                            }}
                          >
                            <Info className="h-3 w-3 text-sky-600 dark:text-cyan-400" />
                            Checks
                            {isExpanded ? (
                              <ChevronUp className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                          </Button>

                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 font-mono text-amber-700 hover:text-amber-900 dark:text-amber-400 dark:hover:text-amber-300 px-2 text-xs font-bold"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectCandidate(row.symbol, row.category);
                            }}
                          >
                            Charts
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Button>

                          {currentPresetId === 'custom' && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-slate-400 hover:text-rose-600 dark:text-zinc-500 dark:hover:text-rose-400"
                              title="Remove from custom watchlist"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeTicker(row.symbol, row.category);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>

                    {/* Expandable Chronological State Gatekeeper Audit Drawer */}
                    {isExpanded && (
                      <TableRow className="bg-slate-50/90 hover:bg-slate-50/90 dark:bg-[#080b12] dark:hover:bg-[#080b12]">
                        <TableCell
                          colSpan={6}
                          className="p-4 border-b border-slate-200 dark:border-zinc-800"
                        >
                          <div className="space-y-3">
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <div>
                                <h4 className="font-mono text-sm font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
                                  <span>
                                    Chronological State Audit —{' '}
                                    {row.displaySymbol}
                                  </span>
                                  <Badge
                                    variant={badgeInfo.variant}
                                    className="font-mono text-[10px]"
                                  >
                                    {row.atsState}
                                  </Badge>
                                  <span className="font-mono text-xs text-slate-600 dark:text-zinc-400">
                                    ClusterDensityCount:{' '}
                                    <strong className="text-slate-950 dark:text-white">
                                      {row.ClusterDensityCount}
                                    </strong>{' '}
                                    · RiskToDidi:{' '}
                                    <strong className="text-amber-700 dark:text-amber-300">
                                      {row.RiskToDidi.toFixed(2)}%
                                    </strong>
                                  </span>
                                </h4>
                                <ul className="mt-2 space-y-1 text-xs text-slate-700 dark:text-zinc-300 list-disc pl-5">
                                  {row.reasoningBullets.map((bullet, bIdx) => (
                                    <li key={bIdx}>{bullet}</li>
                                  ))}
                                </ul>
                              </div>

                              <Button
                                size="sm"
                                onClick={() =>
                                  onSelectCandidate(row.symbol, row.category)
                                }
                              >
                                Launch 6-Pane Terminal
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </TableBody>
        </Table>

        {filteredRows.length > visibleLimit && (
          <div className="flex items-center justify-center border-t border-slate-200 bg-slate-50 dark:border-zinc-800 dark:bg-[#080a0f] p-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setVisibleLimit((prev) => prev + 60)}
            >
              Load More ({visibleLimit} of {filteredRows.length} assets shown)
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
};
