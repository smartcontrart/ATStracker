'use client';

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { StockSector } from '@/data/stockSectors';
import { UNIVERSE_PRESETS } from '@/lib/assetUniverses';
import {
  compareScreenerResults,
  normalizeScreenerScore,
  reScoreScreenerRowWithLiveQuote,
  type ScreenerSortKey,
} from '@/lib/atsScreener';
import type { AssetCategory, ScreenerResult, Timeframe } from '@/types/ats';

export type { StockSector };

export type ActiveDashboardView = 'screener' | 'charts';
export type ThemeMode = 'dark' | 'light';
export type DirectionFilter = 'ALL' | 'LONG' | 'SHORT';
export type StockIndexFilter = 'sp500' | 'stoxx600' | 'russell2000';
export type StepNumber = 1 | 2 | 3 | 4;
export type TimeframeFilterScope = 'TRIGGER' | 'HTF';
export type AtsStateFilter =
  | 'ALL'
  | 'ACTIVE'
  | 'STEP2'
  | 'STEP1'
  | 'INVALIDATED';

export interface ATSUIPreferences {
  showJack: boolean;
  showOggy: boolean;
  showBollinger: boolean;
  showSAR: boolean;
  showDidi: boolean;
  syncCrosshair: boolean;
  onlyWallCandidates: boolean;
  directionFilter: DirectionFilter;
  stateFilter: AtsStateFilter;
  stepFilters: StepNumber[];
  timeframeFilters: Timeframe[];
  timeframeFilterScope: TimeframeFilterScope;
  sortBy: ScreenerSortKey;
  indexFilters: StockIndexFilter[];
  sectorFilters: StockSector[];
}

export interface ScanProgressState {
  completed: number;
  total: number;
}

export interface SnapshotCacheEntry {
  scannedAt: string;
  universes: Record<string, string[]>;
  results: ScreenerResult[];
}

function filterSnapshotForPreset(
  snapshot: SnapshotCacheEntry,
  category: AssetCategory,
  presetId: string,
  watchlist: string[]
): ScreenerResult[] {
  if (
    presetId === 'all_combined' ||
    presetId === 'top100' ||
    presetId === 'top50' ||
    presetId === 'all_commodities'
  ) {
    return sortScreenerRows(snapshot.results);
  }

  let allowed: Set<string> | null = null;
  if (presetId === 'custom') {
    allowed = new Set(watchlist);
  } else if (
    snapshot.universes &&
    Array.isArray(snapshot.universes[presetId]) &&
    snapshot.universes[presetId].length > 0
  ) {
    allowed = new Set(snapshot.universes[presetId]);
  } else {
    const presetObj = UNIVERSE_PRESETS[category].find((p) => p.id === presetId);
    if (presetObj?.tickers) {
      allowed = new Set(presetObj.tickers);
    }
  }

  if (!allowed) return sortScreenerRows(snapshot.results);
  return sortScreenerRows(
    snapshot.results.filter(
      (r) => allowed!.has(r.symbol) || allowed!.has(r.displaySymbol)
    )
  );
}

export const DEFAULT_WATCHLISTS: Record<AssetCategory, string[]> = {
  stocks: [
    'AAPL', 'NVDA', 'MSFT', 'TSLA', 'META', 'AMZN', 'GOOGL', 'AMD',
    'NFLX', 'PLTR', 'JPM', 'COIN', 'AVGO', 'SPY', 'QQQ',
  ],
  crypto: [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
    'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT',
  ],
  forex: [
    'DX-Y.NYB', 'EURUSD=X', 'GBPUSD=X', 'USDJPY=X', 'AUDUSD=X',
    'USDCAD=X', 'USDCHF=X', 'NZDUSD=X', 'USDMXN=X', 'EURJPY=X',
  ],
  commodities: [
    'GC=F', 'SI=F', 'CL=F', 'BZ=F', 'NG=F', 'HG=F',
    'ZC=F', 'ZW=F', 'GLD', 'SLV', 'USO', 'COPX',
  ],
};

function formatWatchlistTicker(raw: string, category: AssetCategory): string {
  const clean = raw.trim().toUpperCase();
  if (!clean) return '';

  if (clean === 'DXY' || clean === 'DX-Y.NYB') return 'DX-Y.NYB';
  if (clean === 'DJI' || clean === '^DJI') return '^DJI';

  if (category === 'forex') {
    const alpha = clean.replace(/=X$/i, '').replace(/[^A-Z]/g, '');
    if (alpha.length === 6) return `${alpha}=X`;
    return clean.endsWith('=X') ? clean : `${clean}=X`;
  }

  if (category === 'crypto') {
    const stripped = clean.replace(/[-/]/g, '').replace(/USD$/, 'USDT');
    return stripped.endsWith('USDT') ? stripped : `${stripped}USDT`;
  }

  return clean.replace(/^([A-Z0-9]+)\.([AB])$/, '$1-$2');
}

function sortScreenerRows(rows: ScreenerResult[]): ScreenerResult[] {
  return [...rows].sort((a, b) => compareScreenerResults(a, b, 'STATE'));
}

type BooleanPreferenceKey = Exclude<
  keyof ATSUIPreferences,
  | 'directionFilter'
  | 'stateFilter'
  | 'stepFilters'
  | 'timeframeFilters'
  | 'timeframeFilterScope'
  | 'sortBy'
  | 'indexFilters'
  | 'sectorFilters'
>;

interface ATSStoreState {
  theme: ThemeMode;
  watchlists: Record<AssetCategory, string[]>;
  universePreset: Record<AssetCategory, string>;
  activeView: ActiveDashboardView;
  activeCategory: AssetCategory;
  selectedAsset: {
    symbol: string;
    category: AssetCategory;
  };
  uiPreferences: ATSUIPreferences;

  screenerResults: Record<AssetCategory, ScreenerResult[]>;
  screenerLoading: Record<AssetCategory, boolean>;
  liveQuotesLoading: Record<AssetCategory, boolean>;
  lastLiveQuotedAt: Record<AssetCategory, string | null>;
  scanProgress: Record<AssetCategory, ScanProgressState>;
  screenerErrors: Record<AssetCategory, string | null>;
  lastScannedAt: Record<AssetCategory, string | null>;
  snapshotCache: Record<AssetCategory, SnapshotCacheEntry | null>;
  dataSource: Record<AssetCategory, 'snapshot' | 'live' | null>;
  snapshotChecked: Record<AssetCategory, boolean>;

  getActiveSymbolsForCategory: (category: AssetCategory) => string[];
  getPresetCount: (category: AssetCategory, presetId: string) => number | null;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setActiveView: (view: ActiveDashboardView) => void;
  setActiveCategory: (category: AssetCategory) => void;
  setUniversePreset: (category: AssetCategory, presetId: string) => void;
  loadSnapshot: (category: AssetCategory, entry: SnapshotCacheEntry) => void;
  markSnapshotChecked: (category: AssetCategory) => void;
  selectAssetAndNavigate: (symbol: string, category: AssetCategory) => void;
  setSelectedAsset: (symbol: string, category: AssetCategory) => void;
  addTicker: (rawTicker: string, category: AssetCategory) => string | null;
  removeTicker: (symbol: string, category: AssetCategory) => void;
  resetWatchlist: (category: AssetCategory) => void;
  toggleUIPreference: (key: BooleanPreferenceKey) => void;
  setDirectionFilter: (dir: DirectionFilter) => void;
  setStateFilter: (filter: AtsStateFilter) => void;
  toggleStepFilter: (step: StepNumber) => void;
  clearStepFilters: () => void;
  toggleTimeframeFilter: (tf: Timeframe) => void;
  clearTimeframeFilters: () => void;
  setTimeframeFilterScope: (scope: TimeframeFilterScope) => void;
  setSortBy: (sortKey: ScreenerSortKey) => void;
  toggleIndexFilter: (index: StockIndexFilter) => void;
  clearIndexFilters: () => void;
  toggleSectorFilter: (sector: StockSector) => void;
  clearSectorFilters: () => void;

  startCategoryScan: (
    category: AssetCategory,
    total: number,
    clearExisting?: boolean
  ) => void;
  appendScreenerBatch: (
    category: AssetCategory,
    batchResults: ScreenerResult[],
    completedCount: number,
    totalCount: number
  ) => void;
  upsertSingleScreenerResult: (result: ScreenerResult) => void;
  setLiveQuotesLoading: (category: AssetCategory, loading: boolean) => void;
  applyLiveQuotes: (
    category: AssetCategory,
    quotes: Record<string, [number, number]>,
    quotedAt: string
  ) => void;
  finishCategoryScan: (category: AssetCategory, error?: string | null) => void;
}

export const useATSStore = create<ATSStoreState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      watchlists: DEFAULT_WATCHLISTS,
      universePreset: {
        stocks: 'all_combined',
        crypto: 'top100',
        forex: 'top50',
        commodities: 'all_commodities',
      },
      activeView: 'screener',
      activeCategory: 'stocks',
      selectedAsset: {
        symbol: 'AAPL',
        category: 'stocks',
      },
      uiPreferences: {
        showJack: true,
        showOggy: true,
        showBollinger: true,
        showSAR: true,
        showDidi: true,
        syncCrosshair: true,
        onlyWallCandidates: false,
        directionFilter: 'ALL',
        stateFilter: 'ALL',
        stepFilters: [],
        timeframeFilters: [],
        timeframeFilterScope: 'TRIGGER',
        sortBy: 'STATE',
        indexFilters: [],
        sectorFilters: [],
      },

      screenerResults: {
        stocks: [],
        crypto: [],
        forex: [],
        commodities: [],
      },
      screenerLoading: {
        stocks: false,
        crypto: false,
        forex: false,
        commodities: false,
      },
      liveQuotesLoading: {
        stocks: false,
        crypto: false,
        forex: false,
        commodities: false,
      },
      lastLiveQuotedAt: {
        stocks: null,
        crypto: null,
        forex: null,
        commodities: null,
      },
      scanProgress: {
        stocks: { completed: 0, total: 0 },
        crypto: { completed: 0, total: 0 },
        forex: { completed: 0, total: 0 },
        commodities: { completed: 0, total: 0 },
      },
      screenerErrors: {
        stocks: null,
        crypto: null,
        forex: null,
        commodities: null,
      },
      lastScannedAt: {
        stocks: null,
        crypto: null,
        forex: null,
        commodities: null,
      },
      snapshotCache: {
        stocks: null,
        crypto: null,
        forex: null,
        commodities: null,
      },
      dataSource: {
        stocks: null,
        crypto: null,
        forex: null,
        commodities: null,
      },
      snapshotChecked: {
        stocks: false,
        crypto: false,
        forex: false,
        commodities: false,
      },

      getActiveSymbolsForCategory: (category) => {
        const state = get();
        const presetId = state.universePreset[category];
        const snap = state.snapshotCache[category];
        if (snap && presetId !== 'custom') {
          if (
            presetId === 'all_combined' ||
            presetId === 'top100' ||
            presetId === 'top50' ||
            presetId === 'all_commodities'
          ) {
            return snap.results.map((r) => r.symbol);
          }
          if (
            snap.universes[presetId] &&
            snap.universes[presetId].length > 0
          ) {
            return snap.universes[presetId];
          }
        }
        const presetObj = UNIVERSE_PRESETS[category].find(
          (p) => p.id === presetId
        );
        if (!presetObj || presetObj.tickers === null) {
          return state.watchlists[category];
        }
        return Array.from(
          new Set([...state.watchlists[category], ...presetObj.tickers])
        );
      },

      getPresetCount: (category, presetId) => {
        const state = get();
        const snap = state.snapshotCache[category];
        if (snap) {
          if (
            presetId === 'all_combined' ||
            presetId === 'top100' ||
            presetId === 'top50'
          ) {
            return snap.results.length;
          }
          if (snap.universes[presetId]) {
            return snap.universes[presetId].length;
          }
        }
        if (presetId === 'custom') return state.watchlists[category].length;
        const presetObj = UNIVERSE_PRESETS[category].find(
          (p) => p.id === presetId
        );
        return presetObj?.tickers ? presetObj.tickers.length : null;
      },

      setTheme: (theme) => set({ theme }),

      toggleTheme: () =>
        set((state) => ({
          theme: state.theme === 'dark' ? 'light' : 'dark',
        })),

      setActiveView: (view) => set({ activeView: view }),

      setActiveCategory: (category) => set({ activeCategory: category }),

      setUniversePreset: (category, presetId) =>
        set((state) => {
          const snap = state.snapshotCache[category];
          if (snap && presetId !== 'custom') {
            const filtered = filterSnapshotForPreset(
              snap,
              category,
              presetId,
              state.watchlists[category]
            );
            return {
              universePreset: {
                ...state.universePreset,
                [category]: presetId,
              },
              screenerResults: {
                ...state.screenerResults,
                [category]: filtered,
              },
              dataSource: {
                ...state.dataSource,
                [category]: 'snapshot',
              },
              screenerErrors: {
                ...state.screenerErrors,
                [category]: null,
              },
            };
          }
          return {
            universePreset: {
              ...state.universePreset,
              [category]: presetId,
            },
            screenerResults: {
              ...state.screenerResults,
              [category]: [],
            },
          };
        }),

      loadSnapshot: (category, entry) =>
        set((state) => {
          const normalizedEntry: SnapshotCacheEntry = {
            ...entry,
            results: entry.results.map(normalizeScreenerScore),
          };
          const presetId = state.universePreset[category];
          const filtered = filterSnapshotForPreset(
            normalizedEntry,
            category,
            presetId,
            state.watchlists[category]
          );
          return {
            snapshotCache: {
              ...state.snapshotCache,
              [category]: normalizedEntry,
            },
            snapshotChecked: {
              ...state.snapshotChecked,
              [category]: true,
            },
            dataSource: {
              ...state.dataSource,
              [category]: 'snapshot',
            },
            screenerResults: {
              ...state.screenerResults,
              [category]: filtered,
            },
            screenerLoading: {
              ...state.screenerLoading,
              [category]: false,
            },
            screenerErrors: {
              ...state.screenerErrors,
              [category]: null,
            },
            lastScannedAt: {
              ...state.lastScannedAt,
              [category]: normalizedEntry.scannedAt,
            },
          };
        }),

      markSnapshotChecked: (category) =>
        set((state) => ({
          snapshotChecked: {
            ...state.snapshotChecked,
            [category]: true,
          },
        })),

      selectAssetAndNavigate: (symbol, category) =>
        set({
          selectedAsset: { symbol, category },
          activeCategory: category,
          activeView: 'charts',
        }),

      setSelectedAsset: (symbol, category) =>
        set({
          selectedAsset: { symbol, category },
        }),

      addTicker: (rawTicker, category) => {
        const formatted = formatWatchlistTicker(rawTicker, category);
        if (!formatted) return null;

        const currentList = get().watchlists[category];
        if (!currentList.includes(formatted)) {
          set((state) => ({
            watchlists: {
              ...state.watchlists,
              [category]: [formatted, ...state.watchlists[category]],
            },
          }));
        }
        return formatted;
      },

      removeTicker: (symbol, category) =>
        set((state) => ({
          watchlists: {
            ...state.watchlists,
            [category]: state.watchlists[category].filter(
              (item) => item !== symbol
            ),
          },
          screenerResults: {
            ...state.screenerResults,
            [category]: state.screenerResults[category].filter(
              (r) => r.symbol !== symbol && r.displaySymbol !== symbol
            ),
          },
        })),

      resetWatchlist: (category) =>
        set((state) => ({
          watchlists: {
            ...state.watchlists,
            [category]: DEFAULT_WATCHLISTS[category],
          },
        })),

      toggleUIPreference: (key) =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            [key]: !state.uiPreferences[key],
          },
        })),

      setDirectionFilter: (dir) =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            directionFilter: dir,
          },
        })),

      setStateFilter: (stateFilter) =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            stateFilter,
          },
        })),

      toggleStepFilter: (step) =>
        set((state) => {
          const current = state.uiPreferences.stepFilters ?? [];
          const next = current.includes(step)
            ? current.filter((s) => s !== step)
            : [...current, step].sort((a, b) => a - b);
          return {
            uiPreferences: {
              ...state.uiPreferences,
              stepFilters: next,
              stateFilter: 'ALL',
            },
          };
        }),

      clearStepFilters: () =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            stepFilters: [],
            stateFilter: 'ALL',
          },
        })),

      toggleTimeframeFilter: (tf) =>
        set((state) => {
          const current = state.uiPreferences.timeframeFilters ?? [];
          const next = current.includes(tf)
            ? current.filter((t) => t !== tf)
            : [...current, tf];
          return {
            uiPreferences: {
              ...state.uiPreferences,
              timeframeFilters: next,
            },
          };
        }),

      clearTimeframeFilters: () =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            timeframeFilters: [],
          },
        })),

      setTimeframeFilterScope: (scope) =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            timeframeFilterScope: scope,
            timeframeFilters: [],
          },
        })),

      setSortBy: (sortBy) =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            sortBy,
          },
        })),

      toggleIndexFilter: (index) =>
        set((state) => {
          const current = state.uiPreferences.indexFilters ?? [];
          const exists = current.includes(index);
          const next = exists
            ? current.filter((i) => i !== index)
            : [...current, index];
          const snap = state.snapshotCache.stocks;
          const shouldExpandPreset =
            snap &&
            state.universePreset.stocks !== 'all_combined' &&
            state.universePreset.stocks !== 'custom';
          return {
            uiPreferences: {
              ...state.uiPreferences,
              indexFilters: next,
            },
            ...(shouldExpandPreset
              ? {
                  universePreset: {
                    ...state.universePreset,
                    stocks: 'all_combined',
                  },
                  screenerResults: {
                    ...state.screenerResults,
                    stocks: sortScreenerRows(snap.results),
                  },
                }
              : {}),
          };
        }),

      clearIndexFilters: () =>
        set((state) => {
          const snap = state.snapshotCache.stocks;
          const shouldExpandPreset =
            snap &&
            (state.universePreset.stocks === 'sp500' ||
              state.universePreset.stocks === 'stoxx600' ||
              state.universePreset.stocks === 'russell2000');
          return {
            uiPreferences: {
              ...state.uiPreferences,
              indexFilters: [],
            },
            ...(shouldExpandPreset
              ? {
                  universePreset: {
                    ...state.universePreset,
                    stocks: 'all_combined',
                  },
                  screenerResults: {
                    ...state.screenerResults,
                    stocks: sortScreenerRows(snap.results),
                  },
                }
              : {}),
          };
        }),

      toggleSectorFilter: (sector) =>
        set((state) => {
          const current = state.uiPreferences.sectorFilters ?? [];
          const exists = current.includes(sector);
          const next = exists
            ? current.filter((s) => s !== sector)
            : [...current, sector];
          return {
            uiPreferences: {
              ...state.uiPreferences,
              sectorFilters: next,
            },
          };
        }),

      clearSectorFilters: () =>
        set((state) => ({
          uiPreferences: {
            ...state.uiPreferences,
            sectorFilters: [],
          },
        })),

      startCategoryScan: (category, total, clearExisting = true) =>
        set((state) => ({
          screenerLoading: {
            ...state.screenerLoading,
            [category]: true,
          },
          scanProgress: {
            ...state.scanProgress,
            [category]: { completed: 0, total },
          },
          screenerErrors: {
            ...state.screenerErrors,
            [category]: null,
          },
          screenerResults: clearExisting
            ? { ...state.screenerResults, [category]: [] }
            : state.screenerResults,
        })),

      appendScreenerBatch: (
        category,
        batchResults,
        completedCount,
        totalCount
      ) =>
        set((state) => {
          const map = new Map<string, ScreenerResult>();
          for (const existing of state.screenerResults[category]) {
            map.set(existing.symbol, existing);
          }
          for (const incoming of batchResults) {
            const norm = normalizeScreenerScore(incoming);
            map.set(norm.symbol, norm);
          }
          const merged = sortScreenerRows(Array.from(map.values()));

          // Also keep snapshotCache warm with any fresh live intraday updates
          const existingSnap = state.snapshotCache[category];
          let nextSnap = existingSnap;
          if (existingSnap && batchResults.length > 0) {
            const snapMap = new Map<string, ScreenerResult>();
            for (const s of existingSnap.results) snapMap.set(s.symbol, s);
            for (const inc of batchResults) {
              const norm = normalizeScreenerScore(inc);
              snapMap.set(norm.symbol, norm);
            }
            nextSnap = {
              ...existingSnap,
              results: sortScreenerRows(Array.from(snapMap.values())),
            };
          }

          return {
            screenerResults: {
              ...state.screenerResults,
              [category]: merged,
            },
            snapshotCache: {
              ...state.snapshotCache,
              [category]: nextSnap,
            },
            dataSource: {
              ...state.dataSource,
              [category]: existingSnap ? 'snapshot' : 'live',
            },
            scanProgress: {
              ...state.scanProgress,
              [category]: { completed: completedCount, total: totalCount },
            },
            lastScannedAt: {
              ...state.lastScannedAt,
              [category]: new Date().toISOString(),
            },
          };
        }),

      upsertSingleScreenerResult: (rawResult) =>
        set((state) => {
          const result = normalizeScreenerScore(rawResult);
          const cat = result.category;
          const map = new Map<string, ScreenerResult>();
          for (const existing of state.screenerResults[cat]) {
            map.set(existing.symbol, existing);
          }
          map.set(result.symbol, result);

          return {
            screenerResults: {
              ...state.screenerResults,
              [cat]: sortScreenerRows(Array.from(map.values())),
            },
          };
        }),

      setLiveQuotesLoading: (category, loading) =>
        set((state) => ({
          liveQuotesLoading: {
            ...state.liveQuotesLoading,
            [category]: loading,
          },
        })),

      applyLiveQuotes: (category, quotes, quotedAt) =>
        set((state) => {
          const existing = state.screenerResults[category];
          if (!existing || existing.length === 0) return {};

          let changed = false;
          const updated = existing.map((row) => {
            const q = quotes[row.symbol] ?? quotes[row.displaySymbol];
            if (!q) return row;
            changed = true;
            return reScoreScreenerRowWithLiveQuote(row, q[0], q[1]);
          });

          if (!changed) {
            return {
              lastLiveQuotedAt: {
                ...state.lastLiveQuotedAt,
                [category]: quotedAt,
              },
            };
          }

          return {
            screenerResults: {
              ...state.screenerResults,
              [category]: sortScreenerRows(updated),
            },
            lastLiveQuotedAt: {
              ...state.lastLiveQuotedAt,
              [category]: quotedAt,
            },
          };
        }),

      finishCategoryScan: (category, error = null) =>
        set((state) => ({
          screenerLoading: {
            ...state.screenerLoading,
            [category]: false,
          },
          screenerErrors: {
            ...state.screenerErrors,
            [category]: error,
          },
          lastScannedAt: {
            ...state.lastScannedAt,
            [category]: new Date().toISOString(),
          },
        })),
    }),
    {
      name: 'ats-mtf-screener-storage-v4',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        theme: state.theme,
        watchlists: state.watchlists,
        universePreset: state.universePreset,
        activeView: state.activeView,
        activeCategory: state.activeCategory,
        selectedAsset: state.selectedAsset,
        uiPreferences: state.uiPreferences,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<ATSStoreState>;
        return {
          ...currentState,
          ...persisted,
          watchlists: {
            ...currentState.watchlists,
            ...(persisted.watchlists ?? {}),
          },
          universePreset: {
            ...currentState.universePreset,
            ...(persisted.universePreset ?? {}),
          },
          uiPreferences: {
            ...currentState.uiPreferences,
            ...(persisted.uiPreferences ?? {}),
          },
        };
      },
    }
  )
);
