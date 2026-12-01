'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Moon, RotateCcw, Sun } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChartsView } from '@/components/charts/ChartsView';
import { KonamiYoloOverlay } from '@/components/easter-egg/KonamiYoloOverlay';
import { YoloFallingKnifeButton } from '@/components/easter-egg/YoloFallingKnifeModal';
import { Sidebar } from '@/components/layout/Sidebar';
import { ScreenerView } from '@/components/screener/ScreenerView';
import { compareScreenerResults } from '@/lib/atsScreener';
import { type ActiveDashboardView, useATSStore } from '@/store/useATSStore';
import type { AssetCategory, ScreenerResult } from '@/types/ats';

const VALID_CATEGORIES = new Set<AssetCategory>(['stocks', 'crypto', 'forex']);

export const ATSDashboard: React.FC = () => {
  const router = useRouter();
  const searchParams = useSearchParams();

  const {
    theme,
    toggleTheme,
    activeView,
    activeCategory,
    setActiveView,
    setActiveCategory,
    selectAssetAndNavigate,
    selectedAsset,
    watchlists,
    screenerResults,
    screenerLoading,
    getActiveSymbolsForCategory,
    startCategoryScan,
    appendScreenerBatch,
    finishCategoryScan,
  } = useATSStore();

  const [gravityFlipped, setGravityFlipped] = useState(false);
  const [flipOriginY, setFlipOriginY] = useState<string>('50vh');

  const handleToggleGravityFlip = useCallback(() => {
    setGravityFlipped((prev) => {
      if (!prev && typeof window !== 'undefined') {
        const viewportCenterY = Math.round(
          window.scrollY + window.innerHeight / 2
        );
        setFlipOriginY(`${viewportCenterY}px`);
      }
      return !prev;
    });
  }, []);

  // Press Escape to restore gravity if flipped 180°
  useEffect(() => {
    if (!gravityFlipped) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setGravityFlipped(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gravityFlipped]);

  // Apply persisted Dark / Day theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Synchronize deep-link URL query parameters (?view=charts&symbol=AAPL&category=stocks) into Zustand
  useEffect(() => {
    const viewParam = searchParams.get('view');
    const symbolParam = searchParams.get('symbol');
    const categoryParam = searchParams.get('category') as AssetCategory | null;

    const validCategory: AssetCategory =
      categoryParam && VALID_CATEGORIES.has(categoryParam)
        ? categoryParam
        : selectedAsset.category;

    if (symbolParam) {
      selectAssetAndNavigate(symbolParam.toUpperCase(), validCategory);
    } else if (viewParam === 'charts' || viewParam === 'screener') {
      setActiveView(viewParam);
      if (categoryParam && VALID_CATEGORIES.has(categoryParam)) {
        setActiveCategory(categoryParam);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Background warmup when starting directly on the 6-Chart Page so Sidebar Top Hit List
  // and Quick Switch tickers always display live Confidence Scores
  useEffect(() => {
    if (activeView !== 'charts') return;
    if (
      screenerResults[activeCategory].length > 0 ||
      screenerLoading[activeCategory]
    ) {
      return;
    }

    let cancelled = false;
    const warmupSymbols = getActiveSymbolsForCategory(activeCategory).slice(
      0,
      25
    );
    if (warmupSymbols.length === 0) return;

    startCategoryScan(activeCategory, warmupSymbols.length, false);
    const qs = new URLSearchParams({
      category: activeCategory,
      symbols: warmupSymbols.join(','),
    });

    fetch(`/api/screener?${qs.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        appendScreenerBatch(
          activeCategory,
          (json.results || []) as ScreenerResult[],
          warmupSymbols.length,
          warmupSymbols.length
        );
        finishCategoryScan(activeCategory, null);
      })
      .catch(() => {
        if (!cancelled) finishCategoryScan(activeCategory, null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeCategory,
    activeView,
    appendScreenerBatch,
    finishCategoryScan,
    getActiveSymbolsForCategory,
    screenerLoading,
    screenerResults,
    startCategoryScan,
  ]);

  const handleNavigateView = useCallback(
    (view: ActiveDashboardView) => {
      setActiveView(view);
      if (view === 'screener') {
        router.push('/?view=screener', { scroll: false });
      } else {
        const qs = new URLSearchParams({
          view: 'charts',
          symbol: selectedAsset.symbol,
          category: selectedAsset.category,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      }
    },
    [router, selectedAsset.category, selectedAsset.symbol, setActiveView]
  );

  const handleSelectCandidate = useCallback(
    (symbol: string, category: AssetCategory) => {
      selectAssetAndNavigate(symbol, category);
      const qs = new URLSearchParams({
        view: 'charts',
        symbol,
        category,
      });
      router.push(`/?${qs.toString()}`, { scroll: false });
    },
    [router, selectAssetAndNavigate]
  );

  const handleSwitchCategory = useCallback(
    (nextCategory: AssetCategory) => {
      setActiveCategory(nextCategory);

      if (activeView === 'charts') {
        const topScanned = [...screenerResults[nextCategory]].sort((a, b) =>
          compareScreenerResults(a, b, 'STATE')
        )[0];
        const fallbackSymbol =
          topScanned?.symbol ||
          watchlists[nextCategory][0] ||
          (nextCategory === 'crypto'
            ? 'BTCUSDT'
            : nextCategory === 'forex'
            ? 'EURUSD=X'
            : 'AAPL');

        selectAssetAndNavigate(fallbackSymbol, nextCategory);
        const qs = new URLSearchParams({
          view: 'charts',
          symbol: fallbackSymbol,
          category: nextCategory,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      } else {
        const qs = new URLSearchParams({
          view: 'screener',
          category: nextCategory,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      }
    },
    [
      activeView,
      router,
      screenerResults,
      selectAssetAndNavigate,
      setActiveCategory,
      watchlists,
    ]
  );

  return (
    <>
      <KonamiYoloOverlay />

      <div
        style={{
          transformOrigin: `50% ${flipOriginY}`,
          transform: gravityFlipped ? 'rotate(180deg)' : 'rotate(0deg)',
        }}
        className="flex min-h-screen flex-col text-slate-900 dark:text-zinc-100 lg:flex-row transition-transform duration-700 ease-in-out"
      >
        <Sidebar
          onNavigateView={handleNavigateView}
          onSelectAsset={handleSelectCandidate}
          onSwitchCategory={handleSwitchCategory}
          gravityFlipped={gravityFlipped}
          onToggleGravityFlip={handleToggleGravityFlip}
        />

      <div className="flex flex-1 flex-col min-w-0">
        {/* Bloomberg-meets-Degen Terminal Status Bar + YOLO + Dark/Day Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-4 py-1.5 font-mono text-[10px] tracking-wider text-slate-500 dark:border-zinc-800/90 dark:bg-[#080a0f]/95 dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]" />
              LIVE TAPE
            </span>
            <span className="text-slate-300 dark:text-zinc-700">|</span>
            <span className="font-black text-amber-600 dark:text-amber-400">
              SmartBerg
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-zinc-700">
              //
            </span>
            <span className="hidden sm:inline text-slate-600 dark:text-zinc-400">
              Providing wrong non-financial advice since 2026
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden xl:inline text-slate-500 dark:text-zinc-500">
              <span className="rounded border border-amber-400/60 bg-amber-50 px-1 py-0.5 text-amber-800 font-bold dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
                ⌘K &lt;GO&gt;
              </span>{' '}
              SNIPE
            </span>

            {/* Pure Falling Knife YOLO Button */}
            <YoloFallingKnifeButton onSelectAsset={handleSelectCandidate} />

            {/* Dark / Day Theme Switch */}
            <button
              type="button"
              onClick={toggleTheme}
              title={
                theme === 'dark'
                  ? 'Switch to Day Theme'
                  : 'Switch to Dark Degen Theme'
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-800 transition-colors hover:border-amber-500 hover:bg-amber-50 dark:border-zinc-700 dark:bg-[#111622] dark:text-amber-300 dark:hover:border-amber-400 dark:hover:bg-amber-500/10"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3 w-3 text-amber-400" />
                  <span>Day Theme</span>
                </>
              ) : (
                <>
                  <Moon className="h-3 w-3 text-indigo-600" />
                  <span>Dark Theme</span>
                </>
              )}
            </button>
          </div>
        </div>

        <main className="flex-1 min-w-0 p-4 sm:p-6 overflow-y-auto">
          {activeView === 'screener' ? (
            <ScreenerView
              onSelectCandidate={handleSelectCandidate}
              onSwitchCategory={handleSwitchCategory}
            />
          ) : (
            <ChartsView
              onBackToScreener={() => handleNavigateView('screener')}
              onChangeTicker={handleSelectCandidate}
            />
          )}
        </main>
      </div>
      </div>

      {/* Right-Side-Up Floating Toast When Gravity Is Flipped 180° */}
      {gravityFlipped &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{ zIndex: 99990 }}
            className="fixed bottom-5 left-1/2 -translate-x-1/2 flex flex-wrap items-center gap-3 rounded-xl border-2 border-amber-400 bg-[#0b0e14]/95 px-4 py-2.5 font-mono text-xs text-zinc-100 shadow-[0_0_32px_rgba(245,158,11,0.4)] backdrop-blur-md"
          >
            <span className="text-base leading-none">🙃</span>
            <div>
              <span className="font-black text-amber-400">
                FIXED YOUR PORTFOLIO
              </span>
              <span className="mx-1.5 text-zinc-500">—</span>
              <span className="font-semibold text-emerald-400">
                Stonks only go up now.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setGravityFlipped(false)}
              className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-black text-black transition-colors hover:bg-amber-400"
            >
              <RotateCcw className="h-3 w-3" />
              Flip Back (Esc)
            </button>
          </div>,
          document.body
        )}
    </>
  );
};
